package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"

	"github.com/modelcontextprotocol/go-sdk/jsonrpc"
)

const maxLine = 16 << 20

// lines stands between stdin and the MCP library, which ends the session without a word at the first
// line it cannot take. Here such a line is answered with an error and left out, and the session goes on.
type lines struct {
	in      *bufio.Reader
	closer  io.Closer
	out     io.Writer // the library writes there too: each answer is one Write, and os.File takes one at a time
	max     int
	batches bool // the protocol of this session still has them
	left    []byte
}

func (l *lines) Close() error { return l.closer.Close() }

func (l *lines) Read(p []byte) (int, error) {
	for len(l.left) == 0 {
		line, whole, err := l.next()
		// Windows programs like to begin with a byte order mark, and the library refuses even a space
		// after the message.
		line = bytes.TrimSpace(bytes.TrimPrefix(line, []byte("\ufeff")))
		if !whole {
			l.refuse(jsonrpc.CodeParseError, nil, "This message is over 16 MB, so it was not read.")
		} else if len(line) > 0 && l.takes(line) {
			l.left = append(line, '\n')
		} else if err != nil {
			return 0, err
		}
	}
	n := copy(p, l.left)
	l.left = l.left[n:]
	return n, nil
}

// next reads up to the next newline or the end. A line that is too long is read to its end but not kept.
func (l *lines) next() (line []byte, whole bool, err error) {
	for whole = true; ; {
		part, err := l.in.ReadSlice('\n')
		if whole = whole && len(line)+len(part) <= l.max; whole {
			line = append(line, part...)
		} else {
			line = nil
		}
		if err != bufio.ErrBufferFull {
			return line, whole, err
		}
	}
}

// takes says whether the library will take the line, and answers it if not.
func (l *lines) takes(line []byte) bool {
	if !json.Valid(line) {
		l.refuse(jsonrpc.CodeParseError, nil, "This line is not JSON, or it is nested too deeply.")
		return false
	}
	if line[0] == '[' {
		if !l.batches {
			l.refuse(jsonrpc.CodeInvalidRequest, nil, "This protocol version has no batches. Send each message on its own line.")
			return false
		}
		var all []json.RawMessage
		json.Unmarshal(line, &all)
		seen := map[any]bool{}
		for _, one := range all {
			message, err := jsonrpc.DecodeMessage(one)
			call, _ := message.(*jsonrpc.Request)
			if err != nil || call != nil && call.IsCall() && seen[call.ID.Raw()] {
				all = nil
				break
			}
			if call != nil {
				seen[call.ID.Raw()] = true
			}
		}
		if len(all) == 0 {
			l.refuse(jsonrpc.CodeInvalidRequest, nil, "This batch is empty or holds something that is not a JSON-RPC 2.0 message, so none of it was used.")
		}
		return len(all) > 0
	}
	message, err := jsonrpc.DecodeMessage(line)
	if err != nil {
		var call struct{ ID json.RawMessage }
		json.Unmarshal(line, &call)
		l.refuse(jsonrpc.CodeInvalidRequest, call.ID, "This is not a JSON-RPC 2.0 message, or it is nested too deeply. It was not used.")
		return false
	}
	if call, ok := message.(*jsonrpc.Request); ok && call.Method == "initialize" {
		var asked struct{ ProtocolVersion string }
		json.Unmarshal(call.Params, &asked)
		l.batches = asked.ProtocolVersion == "2024-11-05" || asked.ProtocolVersion == "2025-03-26"
	}
	return true
}

func (l *lines) refuse(code int, id json.RawMessage, why string) {
	if len(id) == 0 || id[0] != '"' && id[0] != '-' && (id[0] < '0' || id[0] > '9') {
		id = json.RawMessage("null")
	}
	answer, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": id, "error": map[string]any{"code": code, "message": why}})
	l.out.Write(append(answer, '\n'))
}
