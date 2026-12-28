package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/jsonrpc"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const (
	ping     = `{"jsonrpc":"2.0","id":1,"method":"ping"}`
	greeting = `{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"`
)

// through returns what the library would get and what the AI app is told.
func through(input string, max int) (passed, told string) {
	var out bytes.Buffer
	l := &lines{in: bufio.NewReaderSize(strings.NewReader(input), 16), closer: io.NopCloser(nil), out: &out, max: max}
	all, _ := io.ReadAll(l)
	return string(all), out.String()
}

func TestLines(t *testing.T) {
	deep := func(n int) string {
		return `{"jsonrpc":"2.0","id":"a","method":"tools/call","params":` + strings.Repeat("[", n) + strings.Repeat("]", n) + `}`
	}
	for name, test := range map[string]struct {
		input, passed string
		told          []string // code and id of each answer
	}{
		"space, CRLF, blank lines":  {"\n\r\n  " + ping + " \r\n\n" + ping + "\n", ping + "\n" + ping + "\n", nil},
		"byte order mark":           {"\ufeff" + ping + "\n", ping + "\n", nil},
		"no newline at the end":     {ping, ping + "\n", nil},
		"not JSON":                  {"hello\n" + ping + "\n", ping + "\n", []string{"-32700 null"}},
		"half a line at the end":    {ping + "\n" + ping[:9], ping + "\n", []string{"-32700 null"}},
		"two messages in a line":    {ping + ping + "\n" + ping + "\n", ping + "\n", []string{"-32700 null"}},
		"JSON, not JSON-RPC":        {`{"a":1}` + "\nnull\n5\n" + ping + "\n", ping + "\n", []string{"-32600 null", "-32600 null", "-32600 null"}},
		"wrong version, with an id": {`{"jsonrpc":"1.0","id":7,"method":"ping"}` + "\n", "", []string{"-32600 7"}},
		"id of a wrong kind":        {`{"jsonrpc":"2.0","id":{"a":1},"method":"ping"}` + "\n", "", []string{"-32600 null"}},
		"900 deep":                  {deep(900) + "\n", deep(900) + "\n", nil},
		"2000 deep":                 {deep(2000) + "\n" + ping + "\n", ping + "\n", []string{`-32600 "a"`}},
		"too long":                  {strings.Repeat("x", 5000) + "\n" + ping + "\n", ping + "\n", []string{"-32700 null"}},
		"too long, no end":          {strings.Repeat("x", 5000), "", []string{"-32700 null"}},
		"batch, old protocol":       {greeting + `2025-03-26"}}` + "\n[" + ping + "]\n", greeting + `2025-03-26"}}` + "\n[" + ping + "]\n", nil},
		"batch, newer protocol":     {greeting + `2025-11-25"}}` + "\n[" + ping + "]\n", greeting + `2025-11-25"}}` + "\n", []string{"-32600 null"}},
		"bad batches": {greeting + `2025-03-26"}}` + "\n[]\n[" + ping + "," + ping + "]\n[" + ping + ",1]\n", greeting + `2025-03-26"}}` + "\n",
			[]string{"-32600 null", "-32600 null", "-32600 null"}},
	} {
		t.Run(name, func(t *testing.T) {
			passed, told := through(test.input, 4500)
			if passed != test.passed {
				t.Errorf("passed on %q, want %q", passed, test.passed)
			}
			var codes []string
			for _, line := range strings.Split(strings.TrimSuffix(told, "\n"), "\n") {
				var answer struct {
					Jsonrpc string
					ID      json.RawMessage
					Error   struct {
						Code    json.Number
						Message string
					}
				}
				if line == "" {
					continue
				}
				if json.Unmarshal([]byte(line), &answer) != nil || answer.Jsonrpc != "2.0" || answer.Error.Message == "" {
					t.Error("not an answer:", line)
				}
				codes = append(codes, answer.Error.Code.String()+" "+string(answer.ID))
			}
			if strings.Join(codes, ",") != strings.Join(test.told, ",") {
				t.Errorf("told %q, want %q", codes, test.told)
			}
		})
	}
}

// Whatever comes in, the library must be able to take what is passed on: it reads up to the end.
func FuzzLines(f *testing.F) {
	for _, seed := range []string{ping, "\ufeff" + ping, `{"a":1}`, "[" + ping + "," + ping + "]", `{"jsonrpc":"2.0","id":1.5,"method":"x"}`,
		`{"jsonrpc":"2.0","id":1,"result":{}}`, `{"jsonrpc":"2.0","id":1,"error":{"code":1,"message":"x"}}`, "null", `{"jsonrpc":"2.0","ID":1,"Method":"x"}`, "{}\n\n[]"} {
		f.Add(seed, false)
		f.Add(seed+"\n"+seed, true)
	}
	f.Fuzz(func(t *testing.T, input string, old bool) {
		in := &lines{in: bufio.NewReader(strings.NewReader(input)), closer: io.NopCloser(nil), out: io.Discard, max: maxLine, batches: old}
		conn, err := (&mcp.IOTransport{Reader: in, Writer: discard{}, MaxLineLength: -1}).Connect(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close()
		batch := map[jsonrpc.ID]bool{}
		for {
			message, err := conn.Read(t.Context())
			if err == io.EOF {
				return
			}
			if err != nil {
				// The one thing left to the library: the id of a call in a batch that is still running.
				if len(batch) > 0 && strings.Contains(err.Error(), "previously seen") {
					return
				}
				t.Fatalf("the library ends the session: %v", err)
			}
			if call, ok := message.(*jsonrpc.Request); ok {
				batch[call.ID] = true
			}
		}
	})
}

type discard struct{}

func (discard) Write(p []byte) (int, error) { return len(p), nil }
func (discard) Close() error                { return nil }
