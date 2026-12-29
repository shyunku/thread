package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestToolList(t *testing.T) {
	source, err := os.ReadFile("../../public/electron/agent/tools.json")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(source, toolsJSON) {
		t.Fatal("tools.json here is an old copy: run scripts/build-agent-helper.ps1")
	}
	list, err := loadTools()
	if err != nil || len(list.Tools) != 15 {
		t.Fatal(len(list.Tools), err)
	}
	for _, tool := range list.Tools {
		hints := tool.Annotations
		if hints.DestructiveHint == nil || hints.OpenWorldHint == nil || *hints.OpenWorldHint {
			t.Error(tool.Name, "needs its hints written out: the defaults mean dangerous")
		}
		if (tool.Permission == "delete") != strings.HasPrefix(tool.Name, "delete_") || (hints.ReadOnlyHint && tool.Permission != "read") {
			t.Error(tool.Name, "permission", tool.Permission)
		}
		if len(tool.Description) > 1000 {
			t.Error(tool.Name, "description is long; AI apps cut them")
		}
	}
	if len(list.Instructions) > 2000 {
		t.Error("instructions are long; AI apps cut them at about 2 KB")
	}
}

// The real exe, built as it ships, in a folder with Korean letters and a space.
func TestExe(t *testing.T) {
	folder := filepath.Join(t.TempDir(), "한글 폴더")
	exe := filepath.Join(folder, "thread-mcp.exe")
	build := exec.Command("go", "build", "-ldflags", "-H windowsgui", "-o", exe, ".")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}

	t.Run("lists its tools while Thread is off", func(t *testing.T) {
		session, err := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil).
			Connect(t.Context(), &mcp.CommandTransport{Command: exec.Command(exe, "connection-id-0001")}, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer session.Close()
		tools, err := session.ListTools(t.Context(), nil)
		if err != nil || len(tools.Tools) != 15 {
			t.Fatal(tools, err)
		}
		got, err := session.CallTool(t.Context(), &mcp.CallToolParams{Name: "list_tasks"})
		if err != nil || !got.IsError || got.Content[0].(*mcp.TextContent).Text != sayOff {
			t.Error(got, err)
		}
	})

	t.Run("says so when it has no connection id", func(t *testing.T) {
		session, err := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil).
			Connect(t.Context(), &mcp.CommandTransport{Command: exec.Command(exe, "ID")}, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer session.Close()
		got, err := session.CallTool(t.Context(), &mcp.CallToolParams{Name: "list_tasks"})
		if err != nil || !got.IsError || got.Content[0].(*mcp.TextContent).Text != sayNoConnection {
			t.Error(got, err)
		}
	})

	t.Run("answers a line it cannot read and goes on, and says so when it has to end", func(t *testing.T) {
		command := exec.Command(exe, "connection-id-0001")
		stdin, _ := command.StdinPipe()
		stdout, _ := command.StdoutPipe()
		if err := command.Start(); err != nil {
			t.Fatal(err)
		}
		lines := bufio.NewScanner(stdout)
		for _, step := range []struct{ line, answer string }{
			{"\ufeff" + greeting + `2025-11-25","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}`, `"id":0,"result":`},
			{"hello", `"code":-32700`},
			{ping + " ", `"id":1,"result":`},
		} {
			stdin.Write([]byte(step.line + "\n"))
			if !lines.Scan() || !strings.Contains(lines.Text(), step.answer) {
				t.Errorf("%q was answered with %q", step.line, lines.Text())
			}
		}
		stdout.Close()
		stdin.Write([]byte(ping + "\n"))
		ended := time.AfterFunc(5*time.Second, func() { command.Process.Kill() })
		defer ended.Stop()
		if command.Wait(); command.ProcessState.ExitCode() != 1 {
			t.Error("nobody can hear it, exit", command.ProcessState.ExitCode())
		}
	})

	t.Run("leaves with its AI app even during a call, and leaves nothing behind", func(t *testing.T) {
		called := make(chan struct{}, 1)
		app := startApp(t, folder, func(_ *fakeApp, _ net.Conn, message frame) {
			if message.T == "call" {
				called <- struct{}{} // and never answer
			}
		})
		command := exec.Command(exe, "connection-id-0001")
		stdin, _ := command.StdinPipe()
		stdout, _ := command.StdoutPipe()
		if err := command.Start(); err != nil {
			t.Fatal(err)
		}
		lines := bufio.NewScanner(stdout)
		stdin.Write([]byte(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"old","version":"0"}}}` + "\n"))
		lines.Scan()
		var first struct {
			Result struct{ ProtocolVersion string }
		}
		if json.Unmarshal(lines.Bytes(), &first); first.Result.ProtocolVersion != "2024-11-05" {
			t.Error("an old client was answered in", first.Result.ProtocolVersion)
		}
		stdin.Write([]byte(`{"jsonrpc":"2.0","method":"notifications/initialized"}` + "\n" +
			`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_tasks","arguments":{}}}` + "\n"))
		select {
		case <-called:
		case <-time.After(5 * time.Second):
			t.Fatal("the call never reached Thread")
		}
		begun := time.Now()
		stdin.Close()
		if err := command.Wait(); err != nil {
			t.Error("exit", err)
		}
		if took := time.Since(begun); took > time.Second {
			t.Error("the helper stayed for", took)
		}
		time.Sleep(50 * time.Millisecond)
		if app.kinds() != "call cancel" {
			t.Error("Thread saw", app.kinds())
		}
		files, _ := os.ReadDir(folder)
		if len(files) != 2 {
			t.Error("expected only the exe and endpoint.json, found", files)
		}
	})
}
