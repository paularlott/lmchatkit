package lmchatkit

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	mcplib "github.com/paularlott/mcp"
)

// A tool that asks the person something (MCP elicitation) comes back with
// its questions; the chat calls it again with the answers.

func askingHost(t *testing.T) Host {
	t.Helper()
	srv := mcplib.NewServer("t", "1")
	schema := map[string]any{
		"type":       "object",
		"properties": map[string]any{"approve": map[string]any{"type": "boolean", "title": "Approve"}},
		"required":   []string{"approve"},
	}
	srv.RegisterTool(mcplib.NewTool("create", "creates", mcplib.String("name", "name")), func(ctx context.Context, req *mcplib.ToolRequest) (*mcplib.ToolResponse, error) {
		name, _ := req.String("name")
		res, err := mcplib.Elicit(ctx, mcplib.ElicitForm{Key: "ok", Message: "Create " + name + "?", Schema: schema})
		if err != nil {
			return nil, err
		}
		if !res.Accepted() || res.Content["approve"] != true {
			return mcplib.NewToolResponseText("not created"), nil
		}
		return mcplib.NewToolResponseText("created " + name), nil
	})
	return &StandardHost{MCPServer: func(context.Context) *mcplib.Server { return srv }}
}

func postToolCall(t *testing.T, s *Server, body string) (int, map[string]any) {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/chat/api/tools/call", strings.NewReader(body))
	rec := httptest.NewRecorder()
	s.handleCallTool(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

func newInputServer(t *testing.T, host Host) *Server {
	t.Helper()
	s, err := New(Config{Prefix: "/chat", Host: host, ToolInput: true})
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestHandleCallTool_AsksAndFinishes(t *testing.T) {
	s := newInputServer(t, askingHost(t))
	code, out := postToolCall(t, s, `{"name":"create","arguments":{"name":"Acme"},"accepts_input":true}`)
	need, _ := out["input_required"].(map[string]any)
	if code != http.StatusOK || need == nil {
		t.Fatalf("first call: %d %v", code, out)
	}
	q, _ := need["requests"].(map[string]any)["ok"].(map[string]any)
	if q["message"] != "Create Acme?" || q["requested_schema"] == nil {
		t.Fatalf("asked %v", need)
	}
	state, _ := need["state"].(string)

	for answer, want := range map[string]string{
		`{"action":"accept","content":{"approve":true}}`:  "created Acme",
		`{"action":"accept","content":{"approve":false}}`: "not created",
		`{"action":"decline"}`:                            "not created",
	} {
		body := `{"name":"create","arguments":{"name":"Acme"},"accepts_input":true,"input_responses":{"ok":` + answer + `},"request_state":` + mustJSON(state) + `}`
		code, out := postToolCall(t, s, body)
		if code != http.StatusOK || out["content"] != want || out["input_required"] != nil {
			t.Fatalf("answer %s: %d %v", answer, code, out)
		}
	}

	// The answers are for this call only: other arguments are refused.
	body := `{"name":"create","arguments":{"name":"Other"},"accepts_input":true,"input_responses":{"ok":{"action":"accept","content":{"approve":true}}},"request_state":` + mustJSON(state) + `}`
	if code, out := postToolCall(t, s, body); code != http.StatusBadRequest {
		t.Fatalf("other arguments: %d %v", code, out)
	}
	// A wrongly typed answer is refused.
	body = `{"name":"create","arguments":{"name":"Acme"},"accepts_input":true,"input_responses":{"ok":{"action":"accept","content":{"approve":"yes"}}},"request_state":` + mustJSON(state) + `}`
	if code, out := postToolCall(t, s, body); code != http.StatusBadRequest {
		t.Fatalf("bad answer: %d %v", code, out)
	}
}

// A host without InputToolHost runs tools as before and refuses answers.
func TestHandleCallTool_InputNeedsAnInputHost(t *testing.T) {
	host := &fakeHost{
		tools: []Tool{{Name: "lookup"}},
		callTool: func(ctx context.Context, name string, args json.RawMessage) (ToolResult, error) {
			return ToolResult{Content: "ok"}, nil
		},
	}
	s := newTestServer(t, host)
	if code, out := postToolCall(t, s, `{"name":"lookup","arguments":{}}`); code != http.StatusOK || out["content"] != "ok" {
		t.Fatalf("plain call: %d %v", code, out)
	}
	if code, _ := postToolCall(t, s, `{"name":"lookup","arguments":{},"request_state":"x"}`); code != http.StatusBadRequest {
		t.Fatalf("answers accepted: %d", code)
	}
}

func mustJSON(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

// With InputPrincipal set, a state issued for one person is refused for another.
func TestCallToolWithInput_BoundToThePerson(t *testing.T) {
	host := askingHost(t).(*StandardHost)
	host.InputPrincipal = func(ctx context.Context) string {
		who, _ := ctx.Value(whoKey{}).(string)
		return who
	}
	alice := context.WithValue(context.Background(), whoKey{}, "alice")
	bob := context.WithValue(context.Background(), whoKey{}, "bob")
	args := json.RawMessage(`{"name":"Acme"}`)
	first, err := host.CallToolWithInput(alice, "create", args, nil)
	if err != nil || first.InputRequired == nil {
		t.Fatal(first, err)
	}
	answer := &ToolInput{State: first.InputRequired.State, Responses: map[string]ToolInputResponse{"ok": {Action: "accept", Content: map[string]any{"approve": true}}}}
	if _, err := host.CallToolWithInput(bob, "create", args, answer); !errors.Is(err, mcplib.ErrInvalidElicitationResult) {
		t.Fatalf("bob answered with alice's state: %v", err)
	}
	if res, err := host.CallToolWithInput(alice, "create", args, answer); err != nil || res.Content != "created Acme" {
		t.Fatalf("alice: %+v %v", res, err)
	}
}

type whoKey struct{}

// Input is used only when the host opted in and the caller says it can
// answer: an older chat page, another caller, or a host that didn't opt in
// gets the plain CallTool result as before.
func TestHandleCallTool_InputIsOptIn(t *testing.T) {
	for name, tc := range map[string]struct {
		toolInput bool
		body      string
	}{
		"host did not opt in":  {false, `{"name":"create","arguments":{"name":"Acme"},"accepts_input":true}`},
		"caller cannot answer": {true, `{"name":"create","arguments":{"name":"Acme"}}`},
	} {
		t.Run(name, func(t *testing.T) {
			s, err := New(Config{Prefix: "/chat", Host: askingHost(t), ToolInput: tc.toolInput})
			if err != nil {
				t.Fatal(err)
			}
			code, out := postToolCall(t, s, tc.body)
			if out["input_required"] != nil {
				t.Fatalf("asked anyway: %d %v", code, out)
			}
		})
	}
}

// A host embedding StandardHost that overrides CallTool but not
// CallToolWithInput is not bypassed while ToolInput is off.
type auditingHost struct {
	*StandardHost
	calls int
}

func (h *auditingHost) CallTool(ctx context.Context, name string, args json.RawMessage) (ToolResult, error) {
	h.calls++
	return h.StandardHost.CallTool(ctx, name, args)
}

func TestHandleCallTool_EmbeddedOverrideStillRuns(t *testing.T) {
	host := &auditingHost{StandardHost: askingHost(t).(*StandardHost)}
	s := newTestServer(t, host) // ToolInput off, as for every existing host
	postToolCall(t, s, `{"name":"create","arguments":{"name":"Acme"},"accepts_input":true}`)
	if host.calls != 1 {
		t.Fatalf("the host's CallTool ran %d times, want 1", host.calls)
	}
}
