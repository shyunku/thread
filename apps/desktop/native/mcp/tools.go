package main

import (
	_ "embed"
	"encoding/json"
	"fmt"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// The list is built in, so an AI app gets it at once while Thread is closed or locked. The source is
// public/electron/agent/tools.json, which main reads too; go:embed cannot reach outside this module,
// so scripts/build-agent-helper.ps1 copies it here first.
//
//go:embed tools.json
var toolsJSON []byte

type toolList struct {
	Instructions string `json:"instructions"`
	Tools        []struct {
		Name        string              `json:"name"`
		Title       string              `json:"title"`
		Permission  string              `json:"permission"` // read, write or delete; main enforces it
		Description string              `json:"description"`
		InputSchema json.RawMessage     `json:"inputSchema"`
		Annotations mcp.ToolAnnotations `json:"annotations"`
	} `json:"tools"`
}

func loadTools() (toolList, error) {
	var list toolList
	if err := json.Unmarshal(toolsJSON, &list); err != nil {
		return list, fmt.Errorf("tools.json: %w", err)
	}
	return list, nil
}
