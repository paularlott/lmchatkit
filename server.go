package lmchatkit

import (
	"embed"
	"io"
	"net/http"
)

// Config configures a [Server] at mount time.
type Config struct {
	// Prefix is the URL prefix lmchatkit mounts under, e.g. "/chat". Must be
	// non-empty. Routes are registered as Prefix+"/api/..." and
	// Prefix+"/assets/...". The host owns the Prefix page route itself —
	// see lmchatkit/examples/chat.html.
	Prefix string

	// PersonasDir is the directory scanned for persona TOML files. Empty
	// means no persona files — only the built-in Default persona is offered.
	//
	// Ignored when PersonaSource is set; use whichever fits the host. File
	// watching only applies to this dir, not to a custom source.
	PersonasDir string

	// CommandsDir is the directory scanned for slash-command markdown files.
	// Empty disables slash commands entirely. Ignored when CommandSource is
	// set.
	CommandsDir string

	// PersonaSource overrides PersonasDir. Use this when personas come from
	// somewhere other than the filesystem — typically a database, or a single
	// system-defined persona via [StaticPersonas].
	PersonaSource PersonaSource

	// CommandSource overrides CommandsDir. Same contract as PersonaSource.
	CommandSource CommandSource

	// Host is the contract between lmchatkit and the embedding application.
	// Must be non-nil.
	Host Host

	// AuthMiddleware wraps every lmchatkit HTTP handler. It is the host's
	// responsibility to enforce authentication, sessions, rate limiting, etc.
	// nil means no auth (rare; only appropriate for fully internal hosts).
	AuthMiddleware func(http.Handler) http.Handler

	// History persists chat conversations server-side. nil = browser
	// sessionStorage (no persistence across browser restarts, no
	// cross-tab sync). When non-nil, conversation CRUD endpoints are
	// mounted and the browser switches to server-side mode automatically.
	History HistoryStore

	// Events broadcasts changes to connected SSE clients for cross-tab
	// sync and push notifications (tools/prompts/resources changed).
	// nil = no SSE (browser falls back to polling on chat completion).
	Events *EventBroadcaster

	// FileUpload enables the file-upload button in the chat composer.
	// When true, users can attach images (and other files) which are
	// sent to the LLM as base64-encoded content blocks. Default false —
	// hosts opt in explicitly.
	FileUpload bool

	// ToolInput lets a running tool ask the person questions (MCP
	// elicitation): the model's tool calls go through the Host's
	// InputToolHost, and the chat shows the questions as a form. Default
	// false - hosts opt in explicitly. Only a chat page that says it can
	// answer (accepts_input) is ever given questions, so an older page, or
	// any other caller of /api/tools/call, keeps getting plain results.
	// A Host embedding StandardHost to override CallTool must also override
	// CallToolWithInput (or leave this off), or its CallTool is bypassed.
	ToolInput bool

	// MaxUploadBytes caps the size of a single uploaded file. Zero uses
	// the default (10 MB).
	MaxUploadBytes int64

	// AllowedOrigins lists extra origins ("https://chat.example.com", scheme
	// and host[:port], no path) allowed to make state-changing requests
	// (POST/PUT/PATCH/DELETE). Every such route refuses a browser request
	// from any other origin — see the CSRF rules on Server.csrfGuard. A
	// same-origin page needs nothing here; list the public origin when a
	// reverse proxy rewrites the Host header and does not set
	// X-Forwarded-Host, or when another trusted origin embeds the chat.
	AllowedOrigins []string

	// TrustForwardedHost compares a request's Origin with the first
	// X-Forwarded-Host value instead of the Host header. Set it only behind
	// a reverse proxy that always sets (overwrites) X-Forwarded-Host.
	TrustForwardedHost bool
}

// Server is a self-contained chat UI + backend. Build one with [New] and
// mount it into any *http.ServeMux via [Server.Mount].
type Server struct {
	cfg            Config
	personas       PersonaSource
	personasCloser io.Closer // non-nil when we own a file-backed personaStore
	commands       CommandSource
	commandsCloser io.Closer // non-nil when we own a file-backed commandStore
	host           Host
}

// New builds a Server, eagerly loading personas and slash commands from the
// configured sources so the first request is fast.
func New(cfg Config) (*Server, error) {
	if cfg.Prefix == "" {
		cfg.Prefix = "/chat"
	}
	if cfg.Host == nil {
		return nil, ErrMissingHost
	}

	s := &Server{cfg: cfg, host: cfg.Host}

	// Resolve persona source: explicit > dir > none.
	switch {
	case cfg.PersonaSource != nil:
		s.personas = cfg.PersonaSource
	case cfg.PersonasDir != "":
		store, err := newPersonaStore(cfg.PersonasDir)
		if err != nil {
			return nil, err
		}
		s.personas = store
		s.personasCloser = store
	}
	// Resolve command source.
	switch {
	case cfg.CommandSource != nil:
		s.commands = cfg.CommandSource
	case cfg.CommandsDir != "":
		store, err := newCommandStore(cfg.CommandsDir)
		if err != nil {
			return nil, err
		}
		s.commands = store
		s.commandsCloser = store
	}
	return s, nil
}

// Close releases watchers and goroutines owned by this Server. Sources the
// host supplied via Config.PersonaSource / Config.CommandSource are NOT
// closed — the host owns their lifecycle. Safe to call multiple times.
func (s *Server) Close() {
	if s.personasCloser != nil {
		s.personasCloser.Close()
	}
	if s.commandsCloser != nil {
		s.commandsCloser.Close()
	}
}

// ErrMissingHost is returned by [New] when Config.Host is nil.
var ErrMissingHost = errString("lmchatkit: Config.Host is required")

// errString is a tiny error type so we get a sentinel with a stable message
// without pulling in fmt or errors just for one declaration.
type errString string

func (e errString) Error() string { return string(e) }

// Mount registers lmchatkit's API and asset routes on mux under the
// configured prefix. It deliberately does NOT register a page route —
// the host owns the chat page template (so it lives in the host's
// source tree where Tailwind can scan it). Hosts render /chat
// themselves using the example template shipped at
// lmchatkit/examples/chat.html as a starting point.
//
// Routes registered:
//   - {prefix}/api/...   — chat/tools/prompts/resources endpoints
//   - {prefix}/assets/... — embedded chat.js, chat.css, markdown.js
//
// The host's AuthMiddleware (if set) wraps every handler. Every
// state-changing route (POST/PUT/PATCH/DELETE) is also wrapped, outside the
// AuthMiddleware, in a CSRF guard: the request must be same-origin (or from
// Config.AllowedOrigins, or carry no Origin at all, as a non-browser client
// does) and send Content-Type application/json (multipart/form-data for the
// upload). See [Server.csrfGuard].
func (s *Server) Mount(mux *http.ServeMux) {
	wrap := s.cfg.AuthMiddleware
	if wrap == nil {
		wrap = func(h http.Handler) http.Handler { return h }
	}
	prefix := s.cfg.Prefix
	wrapf := func(h http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			wrap(h).ServeHTTP(w, r)
		}
	}
	// guarded wraps a state-changing route in the CSRF guard, outside the
	// host's AuthMiddleware so a forged request is refused before it reaches
	// the session.
	guarded := func(h http.HandlerFunc, body requestBody) http.HandlerFunc {
		return s.csrfGuard(wrapf(h), body).ServeHTTP
	}

	// API — method-specific patterns avoid conflicts with host catch-all
	// routes (e.g. Go 1.22+ ServeMux "GET /" matches every path on GET,
	// which conflicts with method-agnostic patterns on the same path).
	mux.HandleFunc("GET "+prefix+"/api/personas", wrapf(s.handlePersonas))
	mux.HandleFunc("GET "+prefix+"/api/commands", wrapf(s.handleCommands))
	mux.HandleFunc("GET "+prefix+"/api/models", wrapf(s.handleModels))
	mux.HandleFunc("POST "+prefix+"/api/chat", guarded(s.handleChat, bodyJSON))
	mux.HandleFunc("POST "+prefix+"/api/tools/call", guarded(s.handleCallTool, bodyJSON))
	mux.HandleFunc("GET "+prefix+"/api/prompts", wrapf(s.handleListPrompts))
	mux.HandleFunc("POST "+prefix+"/api/prompts/get", guarded(s.handleGetPrompt, bodyJSON))
	mux.HandleFunc("GET "+prefix+"/api/resources", wrapf(s.handleListResources))
	mux.HandleFunc("POST "+prefix+"/api/resources/read", guarded(s.handleReadResource, bodyJSON))
	mux.HandleFunc("POST "+prefix+"/api/app-proxy", guarded(s.handleAppProxy, bodyJSON))
	mux.HandleFunc("GET "+prefix+"/api/config", wrapf(s.handleConfig))

	// File upload — only mounted when enabled in Config.
	if s.cfg.FileUpload {
		mux.HandleFunc("POST "+prefix+"/api/upload", guarded(s.handleUpload, bodyMultipart))
	}

	// Static assets (chat.js, chat.css, markdown.js bundles).
	mux.HandleFunc("GET "+prefix+"/assets/", wrapf(s.handleAsset))

	// Conversation CRUD — only mounted when a HistoryStore is configured.
	if s.cfg.History != nil {
		mux.HandleFunc("GET "+prefix+"/api/conversations", wrapf(s.handleConversations))
		mux.HandleFunc("GET "+prefix+"/api/conversations/", wrapf(s.handleConversation))
		mux.HandleFunc("PUT "+prefix+"/api/conversations/", guarded(s.handleConversation, bodyJSON))
		mux.HandleFunc("PATCH "+prefix+"/api/conversations/", guarded(s.handleConversation, bodyJSON))
		mux.HandleFunc("DELETE "+prefix+"/api/conversations/", guarded(s.handleConversation, bodyNone))
	}

	// SSE event stream — only mounted when an EventBroadcaster is configured.
	if s.cfg.Events != nil {
		mux.HandleFunc("GET "+prefix+"/api/events", wrapf(s.handleEvents))
	}
}

//go:embed web/dist/chat.js
var assetsFS embed.FS

// AssetFS exposes the bundled chat.js so hosts can serve it from their
// own asset pipeline if they prefer. [Server.Mount] already wires it up
// at {prefix}/assets/chat.js.
var AssetFS = assetsFS
