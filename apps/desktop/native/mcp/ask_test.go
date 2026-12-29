package main

import (
	"bufio"
	"context"
	"errors"
	"io"
	"net"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// A Thread that asks before every call that can be asked in the chat, and answers with what came of it.
func asking(_ *fakeApp, conn net.Conn, message frame) {
	switch {
	case message.T != "call":
	case message.Asked != nil:
		reply(conn, frame{T: "result", ID: message.ID, Text: message.Asked.Token + " " + message.Asked.Action})
	case message.Chat:
		reply(conn, frame{T: "result", ID: message.ID, Ask: &question{Token: "t1", Message: "할 일 2개를 지울까요?"}})
	default:
		reply(conn, frame{T: "result", ID: message.ID, Text: "asked in Thread's window"})
	}
}

func TestAskingInTheChat(t *testing.T) {
	folder := t.TempDir()
	thread := startApp(t, folder, asking)
	says := func(action string) func(context.Context, *mcp.ElicitRequest) (*mcp.ElicitResult, error) {
		return func(_ context.Context, request *mcp.ElicitRequest) (*mcp.ElicitResult, error) {
			if request.Params.Message != "할 일 2개를 지울까요?" {
				t.Error("asked", request.Params.Message)
			}
			if action == "" {
				return nil, errors.New("no way to show it")
			}
			return &mcp.ElicitResult{Action: action}, nil
		}
	}
	for _, version := range []string{"2025-06-18", "2026-07-28"} {
		for _, test := range []struct {
			name string
			ask  func(context.Context, *mcp.ElicitRequest) (*mcp.ElicitResult, error)
			want string
		}{
			{"accept", says("accept"), "t1 accept"},
			{"decline", says("decline"), "t1 decline"},
			{"cancel", says("cancel"), "t1 cancel"},
			{"cannot ask", nil, "asked in Thread's window"},
		} {
			t.Run(version+" "+test.name, func(t *testing.T) {
				session := session(t, folder, version, test.ask)
				got, err := session.CallTool(t.Context(), &mcp.CallToolParams{Name: "delete_tasks", Arguments: map[string]any{"task_ids": []string{"a"}}})
				if err != nil || got.IsError || got.Content[0].(*mcp.TextContent).Text != test.want {
					t.Error(got, err)
				}
			})
		}
	}
	t.Run("an AI app that cannot show it after all", func(t *testing.T) {
		got, err := session(t, folder, "2025-06-18", says("")).CallTool(t.Context(), &mcp.CallToolParams{Name: "delete_tasks"})
		if err != nil || got.Content[0].(*mcp.TextContent).Text != "t1 failed" {
			t.Error(got, err)
		}
	})
	thread.mu.Lock()
	defer thread.mu.Unlock()
	for i, message := range thread.seen {
		if message.Asked != nil && (string(message.Args) != string(thread.seen[i-1].Args) || message.ID == thread.seen[i-1].ID) {
			t.Error("the call after the question is not the same call again", message)
		}
	}
}

// Thread asks once more when the first answer came too late for it, but an answering program and a
// Thread that asks for ever do not keep each other busy.
func TestAskingEnds(t *testing.T) {
	folder := t.TempDir()
	var asked atomic.Int32
	startApp(t, folder, func(_ *fakeApp, conn net.Conn, message frame) {
		if message.T == "call" && message.Chat {
			reply(conn, frame{T: "result", ID: message.ID, Ask: &question{Token: "again", Message: "?"}})
		} else if message.T == "call" {
			reply(conn, frame{T: "result", ID: message.ID, Text: "no"})
		}
	})
	yes := func(context.Context, *mcp.ElicitRequest) (*mcp.ElicitResult, error) {
		asked.Add(1)
		return &mcp.ElicitResult{Action: "accept"}, nil
	}
	got, err := session(t, folder, "2025-06-18", yes).CallTool(t.Context(), &mcp.CallToolParams{Name: "delete_tasks"})
	if err != nil || got.Content[0].(*mcp.TextContent).Text != "no" || asked.Load() != maxAsked {
		t.Error(got, err, asked.Load())
	}
}

// In the newer protocol each call says what the AI app can do, not only the first request.
func TestEachCallSaysWhetherItCanAsk(t *testing.T) {
	const can, cannot = `{"elicitation":{"form":{}}}`, `{}`
	for _, test := range []struct{ first, call, want string }{
		{cannot, can, `"input_required"`}, {can, cannot, "asked in Thread's window"}, {can, `{"elicitation":{"url":{}}}`, "asked in Thread's window"},
	} {
		folder := t.TempDir()
		startApp(t, folder, asking)
		var app atomic.Pointer[client]
		server, err := newServer(newLink(folder), &app)
		if err != nil {
			t.Fatal(err)
		}
		fromApp, toHelper := io.Pipe()
		fromHelper, toApp := io.Pipe()
		go server.Run(t.Context(), &mcp.IOTransport{Reader: fromApp, Writer: toApp})
		said := bufio.NewReader(fromHelper)
		var answer string
		for i, line := range []string{
			`"method":"tools/list","params":{` + about(test.first) + `}`,
			`"method":"tools/call","params":{"name":"delete_tasks","arguments":{"task_ids":["a"]},` + about(test.call) + `}`,
		} {
			io.WriteString(toHelper, `{"jsonrpc":"2.0","id":`+strconv.Itoa(i+1)+`,`+line+"}\n")
			if answer, err = said.ReadString('\n'); err != nil {
				t.Fatal(err)
			}
		}
		if !strings.Contains(answer, test.want) {
			t.Error("first", test.first, "then", test.call, "got", answer)
		}
		toHelper.Close()
		fromHelper.Close()
	}
}
func about(capabilities string) string {
	return `"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientInfo":{"name":"x","version":"1"},"io.modelcontextprotocol/clientCapabilities":` + capabilities + `}`
}

// The AI app takes its call back while the question is open: Thread hears of no answer.
func TestTakenBackWhileAsking(t *testing.T) {
	folder := t.TempDir()
	thread := startApp(t, folder, asking)
	ctx, stop := context.WithCancel(t.Context())
	open := func(inner context.Context, _ *mcp.ElicitRequest) (*mcp.ElicitResult, error) {
		stop()
		<-inner.Done()
		return nil, inner.Err()
	}
	if got, err := session(t, folder, "2025-06-18", open).CallTool(ctx, &mcp.CallToolParams{Name: "delete_tasks"}); err == nil {
		t.Error(got)
	}
	if kinds := thread.kinds(); strings.Count(kinds, "call") != 1 {
		t.Error("Thread saw", kinds)
	}
}

// An AI app of a protocol version, with a way to ask its user or none.
func session(t *testing.T, folder, version string, ask func(context.Context, *mcp.ElicitRequest) (*mcp.ElicitResult, error)) *mcp.ClientSession {
	t.Helper()
	var app atomic.Pointer[client]
	server, err := newServer(newLink(folder), &app)
	if err != nil {
		t.Fatal(err)
	}
	here, there := mcp.NewInMemoryTransports()
	if _, err := server.Connect(t.Context(), there, nil); err != nil {
		t.Fatal(err)
	}
	session, err := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, &mcp.ClientOptions{ElicitationHandler: ask}).
		Connect(t.Context(), here, &mcp.ClientSessionOptions{ProtocolVersion: version})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { session.Close() })
	return session
}
