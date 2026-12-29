// thread-mcp lets an AI app outside Thread (Claude Code, Codex, Claude Desktop) reach the open Thread
// app (#117). The AI app starts it as `thread-mcp.exe <connection id>` and speaks MCP over stdin and
// stdout; every tool call goes on to Thread's main process over a named pipe (link.go, wire.go).
// It never starts Thread or any other program, writes no file and keeps no log. Thread itself runs its
// own copy as `thread-mcp.exe close-folder <folder>` before it puts this program there (folder.go).
package main

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"os"
	"regexp"
	"sync"
	"sync/atomic"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// Raised when the helper itself changes, not with each app release: the app replaces the installed
// helper only when its bytes differ.
const helperVersion = "1.0.0"

var connectionID = regexp.MustCompile(`^[A-Za-z0-9_-]{16,64}$`)

func main() {
	if len(os.Args) == 3 && os.Args[1] == "close-folder" {
		if err := closeFolder(os.Args[2]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	folder, err := exeFolder()
	if err != nil {
		os.Exit(1)
	}
	connection := ""
	if len(os.Args) > 1 && connectionID.MatchString(os.Args[1]) {
		connection = os.Args[1]
	}
	var app atomic.Pointer[client]
	thread := &link{
		folder: folder, connection: connection,
		app: func() client {
			if known := app.Load(); known != nil {
				return *known
			}
			return client{}
		},
		dial:      dialPipe,
		greetWait: 3 * time.Second, answerWait: 45 * time.Second, idleWait: 30 * time.Second,
	}
	server, err := newServer(thread, &app)
	if err != nil {
		os.Exit(1)
	}
	// The end of stdin is how an AI app says it is done; killing it closes the pipe as well.
	in := &lines{in: bufio.NewReader(untilEOF{os.Stdin}), closer: os.Stdin, out: os.Stdout, max: maxLine}
	if server.Run(context.Background(), &mcp.IOTransport{Reader: in, Writer: os.Stdout, MaxLineLength: -1}) != nil {
		os.Exit(1)
	}
}

func newServer(thread *link, app *atomic.Pointer[client]) (*mcp.Server, error) {
	list, err := loadTools()
	if err != nil {
		return nil, err
	}
	server := mcp.NewServer(&mcp.Implementation{Name: "thread", Title: "Thread", Version: helperVersion}, &mcp.ServerOptions{
		Instructions: list.Instructions,
		// Only tools, and the list never changes while the helper runs.
		Capabilities: &mcp.ServerCapabilities{Tools: &mcp.ToolCapabilities{}},
	})
	for _, tool := range list.Tools {
		changes := tool.Permission != "read"
		server.AddTool(&mcp.Tool{Name: tool.Name, Title: tool.Title, Description: tool.Description,
			InputSchema: tool.InputSchema, Annotations: &tool.Annotations},
			func(ctx context.Context, request *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
				if thread.connection == "" {
					return result(refused(sayNoConnection)), nil
				}
				// Main checks the arguments; an older helper must not refuse what a newer app takes.
				return askingCall(ctx, request, func(with consent) answer {
					return thread.call(ctx, request.Params.Name, changes, request.Params.Arguments, with)
				}), nil
			})
	}
	// Clients before 2026-07-28 name themselves in initialize, later ones in every request.
	var once sync.Once
	server.AddReceivingMiddleware(func(next mcp.MethodHandler) mcp.MethodHandler {
		return func(ctx context.Context, method string, request mcp.Request) (mcp.Result, error) {
			remember := func() {
				session, ok := request.GetSession().(*mcp.ServerSession)
				if !ok || session.InitializeParams() == nil || session.InitializeParams().ClientInfo == nil {
					return
				}
				once.Do(func() {
					info := session.InitializeParams().ClientInfo
					app.Store(&client{Name: short(info.Name, 80), Version: short(info.Version, 40)})
					if thread.connection != "" {
						go thread.announce()
					}
				})
			}
			remember()
			answer, err := next(ctx, method, request)
			remember()
			return answer, err
		}
	})
	return server, nil
}

func result(got answer) *mcp.CallToolResult {
	out := &mcp.CallToolResult{IsError: got.failed}
	if got.data != nil {
		out.StructuredContent = got.data
		if got.text == "" {
			got.text = string(got.data) // for clients that read only the text
		}
	}
	out.Content = []mcp.Content{&mcp.TextContent{Text: got.text}}
	return out
}

func short(text string, max int) string {
	if letters := []rune(text); len(letters) > max {
		return string(letters[:max])
	}
	return text
}

// untilEOF makes sure the helper is gone soon after its AI app: the server first lets running calls
// end, and a stuck one must not leave a process behind.
type untilEOF struct{ io.ReadCloser }

func (r untilEOF) Read(p []byte) (int, error) {
	n, err := r.ReadCloser.Read(p)
	if err != nil {
		time.AfterFunc(2*time.Second, func() { os.Exit(0) })
	}
	return n, err
}
