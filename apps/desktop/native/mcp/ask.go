package main

import (
	"context"
	"encoding/json"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// A call the user did not allow for the connection can be asked in the AI app's own chat (#117.6): Thread
// answers with a question, the AI app shows it (MCP elicitation), and the call goes to Thread again with
// what the user said. Thread decides whether to believe it, and asks in a window of its own when the AI
// app cannot show a question.

// From this protocol on a server may not ask during a call. It answers the call with the question, and the
// client sends the call again with the answer.
const protocolAnswersBack = "2026-07-28"

// The one question of an answer, and how often one call may ask: the second time the first answer came
// too late for Thread, more is a loop.
const (
	theQuestion = "allow"
	maxAsked    = 2
)

func askingCall(ctx context.Context, request *mcp.CallToolRequest, call func(consent) answer) *mcp.CallToolResult {
	version, _ := request.Params.Meta[mcp.MetaKeyProtocolVersion].(string)
	later := version >= protocolAnswersBack
	with := consent{chat: canAsk(request.Session)}
	if token := request.Params.RequestState; later && token != "" {
		with.asked = &asked{Token: token, Action: "failed"}
		if said, ok := request.Params.InputResponses[theQuestion].(*mcp.ElicitResult); ok {
			with.asked.Action = said.Action
		}
	}
	for n := 0; ; n++ {
		got := call(with)
		if got.ask == nil {
			return result(got)
		}
		show := &mcp.ElicitParams{Message: got.ask.Message, RequestedSchema: json.RawMessage(`{"type":"object","properties":{}}`)}
		if later {
			return &mcp.CallToolResult{InputRequests: mcp.InputRequestMap{theQuestion: show}, RequestState: got.ask.Token}
		}
		action := "failed"
		if said, err := request.Session.Elicit(ctx, show); err == nil {
			action = said.Action
		} else if ctx.Err() != nil {
			return result(refused(sayTakenBack))
		}
		with = consent{chat: n+1 < maxAsked, asked: &asked{Token: got.ask.Token, Action: action}}
	}
}

// canAsk: whether the AI app says that it can ask its user something.
func canAsk(session *mcp.ServerSession) bool {
	known := session.InitializeParams()
	if known == nil || known.Capabilities == nil || known.Capabilities.Elicitation == nil {
		return false
	}
	can := known.Capabilities.Elicitation
	return can.Form != nil || can.URL == nil
}
