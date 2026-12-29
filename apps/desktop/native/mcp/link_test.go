package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Microsoft/go-winio"
)

// fakeApp stands in for main on a real named pipe. react gets every frame after the handshake and the
// way to answer or to break the pipe.
type fakeApp struct {
	pipes  atomic.Int32
	mu     sync.Mutex
	seen   []frame
	listen net.Listener
}

func startApp(t *testing.T, folder string, react func(app *fakeApp, conn net.Conn, message frame)) *fakeApp {
	t.Helper()
	name := `\\.\pipe\thread-agent-test-` + randomHex(8)
	listener, err := winio.ListenPipe(name, nil)
	if err != nil {
		t.Fatal(err)
	}
	app := &fakeApp{listen: listener}
	t.Cleanup(func() { listener.Close() })
	body, _ := json.Marshal(map[string]string{"pipe": name, "secret": strings.Repeat("00112233445566778899aabbccddeeff", 2)})
	if err := os.WriteFile(filepath.Join(folder, "endpoint.json"), body, 0o600); err != nil {
		t.Fatal(err)
	}
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go func() {
				defer conn.Close()
				hello, err := readFrame(conn, maxHandshakeFrame)
				if err != nil {
					return
				}
				writeFrame(conn, welcome(testSecret, hello, 1), maxHandshakeFrame)
				if open, err := readFrame(conn, maxHandshakeFrame); err != nil || open.Connection != "connection-id-0001" {
					return
				}
				app.pipes.Add(1)
				for {
					message, err := readFrame(conn, maxFrame)
					if err != nil {
						return
					}
					app.mu.Lock()
					app.seen = append(app.seen, message)
					app.mu.Unlock()
					react(app, conn, message)
				}
			}()
		}
	}()
	return app
}

func (a *fakeApp) kinds() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	var out []string
	for _, message := range a.seen {
		out = append(out, message.T)
	}
	return strings.Join(out, " ")
}

func reply(conn net.Conn, message frame) { writeFrame(conn, message, maxFrame) }

func echo(_ *fakeApp, conn net.Conn, message frame) {
	if message.T == "call" {
		reply(conn, frame{T: "result", ID: message.ID, Text: message.Tool + string(message.Args)})
	}
}

func newLink(folder string) *link {
	return &link{folder: folder, connection: "connection-id-0001", app: func() client { return client{Name: "test", Version: "1"} },
		dial: dialPipe, greetWait: 500 * time.Millisecond, answerWait: 2 * time.Second, idleWait: time.Minute}
}

func expectAnswer(t *testing.T, got answer, text string, failed bool) {
	t.Helper()
	if got.text != text || got.failed != failed {
		t.Errorf("got %q failed=%v, want %q failed=%v", got.text, got.failed, text, failed)
	}
}

func TestCallsAndThreadComingAndGoing(t *testing.T) {
	folder := t.TempDir()
	l := newLink(folder)
	expectAnswer(t, l.call(t.Context(), "get_task", false, nil, consent{}), sayOff, true)
	first := startApp(t, folder, echo)
	expectAnswer(t, l.call(t.Context(), "get_task", false, json.RawMessage(`{"task_id":"\ud55c\uae00 <a>"}`), consent{}), `get_task{"task_id":"한글 <a>"}`, false)
	expectAnswer(t, l.call(t.Context(), "list_tasks", false, nil, consent{}), `list_tasks{}`, false)
	if first.pipes.Load() != 1 {
		t.Error("two calls in a row must share a pipe, got", first.pipes.Load())
	}
	// Closed without removing endpoint.json (a crash), then started again with a new pipe.
	first.listen.Close()
	l.live.close()
	expectAnswer(t, l.call(t.Context(), "get_task", false, nil, consent{}), sayOff, true)
	startApp(t, folder, echo)
	expectAnswer(t, l.call(t.Context(), "get_task", false, nil, consent{}), `get_task{}`, false)
	expectAnswer(t, l.call(t.Context(), "create_tasks", true, json.RawMessage(`[1]`), consent{}), sayBadArguments, true)
	expectAnswer(t, l.call(t.Context(), "create_tasks", true, json.RawMessage(`{"a":"`+strings.Repeat("x", maxFrame)+`"}`), consent{}), sayTooLong, true)
}

func TestAnswersFindTheirCalls(t *testing.T) {
	folder := t.TempDir()
	var mu sync.Mutex
	var held []frame
	app := startApp(t, folder, func(_ *fakeApp, conn net.Conn, message frame) {
		mu.Lock()
		defer mu.Unlock()
		if held = append(held, message); len(held) < 20 {
			return
		}
		for i := len(held) - 1; i >= 0; i-- { // last one first
			reply(conn, frame{T: "something_new", ID: held[i].ID})
			reply(conn, frame{T: "result", ID: held[i].ID, Text: string(held[i].Args)})
		}
	})
	l := newLink(folder)
	var wait sync.WaitGroup
	for i := range 20 {
		wait.Go(func() {
			args := fmt.Sprintf(`{"n":%d}`, i)
			expectAnswer(t, l.call(t.Context(), "get_task", false, json.RawMessage(args), consent{}), args, false)
		})
	}
	wait.Wait()
	if app.pipes.Load() != 1 {
		t.Error("20 calls at once opened", app.pipes.Load(), "pipes")
	}
}

func TestIdlePipeIsLetGo(t *testing.T) {
	folder := t.TempDir()
	app := startApp(t, folder, func(a *fakeApp, conn net.Conn, message frame) {
		time.Sleep(150 * time.Millisecond) // longer than the idle time: a running call must keep the pipe
		echo(a, conn, message)
	})
	l := newLink(folder)
	l.idleWait = 60 * time.Millisecond
	expectAnswer(t, l.call(t.Context(), "get_task", false, nil, consent{}), `get_task{}`, false)
	select {
	case <-l.live.gone:
	case <-time.After(time.Second):
		t.Fatal("the pipe stayed open")
	}
	expectAnswer(t, l.call(t.Context(), "get_task", false, nil, consent{}), `get_task{}`, false)
	if app.pipes.Load() != 2 {
		t.Error("pipes", app.pipes.Load())
	}
}

func TestLostAnswers(t *testing.T) {
	// The first call breaks the pipe; what Thread says about it afterwards decides.
	lost := func(verdict *frame) func(*fakeApp, net.Conn, frame) {
		var broke atomic.Bool
		return func(a *fakeApp, conn net.Conn, message frame) {
			switch {
			case message.T == "check":
				verdict.T, verdict.ID = "checked", message.ID
				reply(conn, *verdict)
			case broke.CompareAndSwap(false, true):
				conn.Close()
			default:
				echo(a, conn, message)
			}
		}
	}
	for name, test := range map[string]struct {
		verdict frame
		changes bool
		text    string
		failed  bool
		kinds   string
	}{
		"applied":            {frame{State: "applied", Text: "change 7"}, true, "change 7", false, "call check"},
		"applied, no detail": {frame{State: "applied"}, true, sayApplied, false, "call check"},
		"never arrived":      {frame{State: "not_applied"}, true, "create_tasks{}", false, "call check call"},
		"refused meanwhile":  {frame{State: "not_applied", Error: true, Text: "the user said no", Data: json.RawMessage(`{"error":"refused_by_user"}`)}, true, "the user said no", true, "call check"},
		"locked":             {frame{State: "unknown"}, true, sayUnknown, true, "call check"},
		"reading":            {frame{}, false, "create_tasks{}", false, "call call"},
	} {
		t.Run(name, func(t *testing.T) {
			folder := t.TempDir()
			app := startApp(t, folder, lost(&test.verdict))
			expectAnswer(t, newLink(folder).call(t.Context(), "create_tasks", test.changes, nil, consent{}), test.text, test.failed)
			if app.kinds() != test.kinds {
				t.Errorf("Thread saw %q, want %q", app.kinds(), test.kinds)
			}
			if test.kinds == "call check call" && app.seen[0].ID == app.seen[2].ID {
				t.Error("the number Thread promised to refuse was used again")
			}
			if len(app.seen) > 1 && app.seen[1].T == "check" && app.seen[0].ID != app.seen[1].ID {
				t.Error("asked about another number")
			}
		})
	}
	t.Run("Thread is gone for good", func(t *testing.T) {
		folder := t.TempDir()
		startApp(t, folder, func(a *fakeApp, conn net.Conn, _ frame) { a.listen.Close(); conn.Close() })
		expectAnswer(t, newLink(folder).call(t.Context(), "create_tasks", true, nil, consent{}), sayLost, true)
	})
	t.Run("Thread starts again meanwhile", func(t *testing.T) {
		folder := t.TempDir()
		startApp(t, folder, func(a *fakeApp, conn net.Conn, _ frame) {
			a.listen.Close()
			conn.Close()
			time.AfterFunc(150*time.Millisecond, func() { startApp(t, folder, lost(&frame{State: "applied", Text: "found in the record"})) })
		})
		expectAnswer(t, newLink(folder).call(t.Context(), "create_tasks", true, nil, consent{}), "found in the record", false)
	})
	t.Run("breaks every time", func(t *testing.T) {
		folder := t.TempDir()
		startApp(t, folder, func(_ *fakeApp, conn net.Conn, _ frame) { conn.Close() })
		expectAnswer(t, newLink(folder).call(t.Context(), "get_task", false, nil, consent{}), sayBroken, true)
	})
}

func TestSlowAndCancelled(t *testing.T) {
	folder := t.TempDir()
	stops := func(_ *fakeApp, conn net.Conn, message frame) {
		if message.T == "cancel" {
			reply(conn, frame{T: "result", ID: message.ID, Text: "stopped before it started", Error: true})
		}
	}
	app := startApp(t, folder, stops)
	l := newLink(folder)
	l.answerWait = 100 * time.Millisecond
	expectAnswer(t, l.call(t.Context(), "create_tasks", true, nil, consent{}), "stopped before it started", true)

	ctx, cancel := context.WithCancel(t.Context())
	time.AfterFunc(30*time.Millisecond, cancel)
	begun := time.Now()
	expectAnswer(t, l.call(ctx, "create_tasks", true, nil, consent{}), sayMaybeDone, true)
	if time.Since(begun) > 90*time.Millisecond {
		t.Error("a call taken back by the AI app was waited for")
	}
	time.Sleep(50 * time.Millisecond)
	if app.kinds() != "call cancel call cancel" {
		t.Error("Thread saw", app.kinds())
	}
	// Reading, and a change that was never sent.
	ctx, cancel = context.WithCancel(t.Context())
	time.AfterFunc(30*time.Millisecond, cancel)
	expectAnswer(t, l.call(ctx, "get_task", false, nil, consent{}), sayTakenBack, true)
	expectAnswer(t, l.call(ctx, "create_tasks", true, nil, consent{}), sayTakenBack, true)
	if app.kinds() != "call cancel call cancel call cancel" {
		t.Error("Thread saw", app.kinds())
	}

	startApp(t, folder, func(*fakeApp, net.Conn, frame) {}) // hangs
	l = newLink(folder)
	l.answerWait, l.greetWait = 50*time.Millisecond, 100*time.Millisecond
	expectAnswer(t, l.call(t.Context(), "create_tasks", true, nil, consent{}), sayMaybeLater, true)
	expectAnswer(t, l.call(t.Context(), "get_task", false, nil, consent{}), saySlow, true)

	// Out of time while it waited in Thread: the AI app took nothing back, and may try again.
	startApp(t, folder, func(_ *fakeApp, conn net.Conn, message frame) {
		if message.T == "cancel" {
			reply(conn, frame{T: "result", ID: message.ID, Error: true, Data: json.RawMessage(`{"error":"cancelled","message":"This call was taken back"}`)})
		}
	})
	l = newLink(folder)
	l.answerWait = 50 * time.Millisecond
	expectAnswer(t, l.call(t.Context(), "create_tasks", true, nil, consent{}), saySlow, true)

	// The same after the pipe broke, while Thread was asked what became of the call.
	app = startApp(t, folder, func(_ *fakeApp, conn net.Conn, message frame) {
		switch message.T {
		case "call":
			conn.Close()
		case "cancel":
			reply(conn, frame{T: "checked", ID: message.ID, State: "not_applied", Error: true, Text: "This call was taken back", Data: json.RawMessage(`{"error":"cancelled","message":"This call was taken back"}`)})
		}
	})
	l = newLink(folder)
	l.answerWait = 300 * time.Millisecond
	expectAnswer(t, l.call(t.Context(), "create_tasks", true, nil, consent{}), saySlow, true)
	if app.kinds() != "call check cancel" {
		t.Error("Thread saw", app.kinds())
	}
}

// Taken back while the helper asks whether a lost change was applied: still not known.
func TestTakenBackDuringCheck(t *testing.T) {
	folder := t.TempDir()
	ctx, cancel := context.WithCancel(t.Context())
	startApp(t, folder, func(_ *fakeApp, conn net.Conn, message frame) {
		if message.T == "call" {
			conn.Close()
		} else {
			cancel()
		}
	})
	expectAnswer(t, newLink(folder).call(ctx, "create_tasks", true, nil, consent{}), sayMaybeDone, true)
}

// A pipe that accepts and then says nothing (Thread hangs) must not hold a call longer than the
// handshake may take, however many calls come at once.
func TestSilentPipe(t *testing.T) {
	folder := t.TempDir()
	name := `\\.\pipe\thread-agent-test-` + randomHex(8)
	listener, err := winio.ListenPipe(name, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	go func() {
		for {
			if _, err := listener.Accept(); err != nil {
				return
			}
		}
	}()
	body, _ := json.Marshal(map[string]string{"pipe": name, "secret": strings.Repeat("ab", 32)})
	os.WriteFile(filepath.Join(folder, "endpoint.json"), body, 0o600)
	l := newLink(folder)
	begun := time.Now()
	go l.announce()
	var wait sync.WaitGroup
	for range 16 {
		wait.Go(func() { expectAnswer(t, l.call(t.Context(), "create_tasks", true, nil, consent{}), saySlow, true) })
	}
	ctx, cancel := context.WithCancel(t.Context())
	time.AfterFunc(100*time.Millisecond, cancel)
	expectAnswer(t, l.call(ctx, "create_tasks", true, nil, consent{}), sayTakenBack, true)
	if took := time.Since(begun); took > 300*time.Millisecond {
		t.Error("a call taken back while connecting was held for", took)
	}
	wait.Wait()
	if took := time.Since(begun); took > 900*time.Millisecond {
		t.Error("16 calls at once took", took)
	}
}

// The call that began the search is taken back; the one that waits with it still gets its pipe.
func TestSearchOutlivesItsFirstCall(t *testing.T) {
	folder := t.TempDir()
	startApp(t, folder, echo)
	l := newLink(folder)
	l.dial = func(ctx context.Context, name string) (net.Conn, error) {
		time.Sleep(100 * time.Millisecond)
		return dialPipe(ctx, name)
	}
	ctx, cancel := context.WithCancel(t.Context())
	time.AfterFunc(30*time.Millisecond, cancel)
	var wait sync.WaitGroup
	wait.Go(func() { expectAnswer(t, l.call(ctx, "get_task", false, nil, consent{}), sayTakenBack, true) })
	time.Sleep(10 * time.Millisecond)
	expectAnswer(t, l.call(t.Context(), "get_task", false, nil, consent{}), "get_task{}", false)
	wait.Wait()
}
