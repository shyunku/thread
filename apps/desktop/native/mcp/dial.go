package main

import (
	"context"
	"net"

	"github.com/Microsoft/go-winio"
	"golang.org/x/sys/windows"
)

// dialPipe opens the pipe if this Windows account made it. The secret alone does not show that:
// endpoint.json can be changed by any account its folder lets in, and folders under %LOCALAPPDATA%
// do let some in until closeFolder has been there.
func dialPipe(ctx context.Context, name string) (net.Conn, error) {
	conn, err := winio.DialPipeContext(ctx, name)
	if err != nil {
		return nil, err
	}
	if !madeByUs(windows.Handle(conn.(interface{ Fd() uintptr }).Fd())) {
		conn.Close()
		return nil, errNotThread
	}
	return conn, nil
}

func madeByUs(pipe windows.Handle) bool {
	info, err := windows.GetSecurityInfo(pipe, windows.SE_KERNEL_OBJECT, windows.OWNER_SECURITY_INFORMATION)
	if err != nil {
		return false
	}
	owner, _, err := info.Owner()
	return err == nil && ours(owner)
}

// ours: this account, or the administrators group, which owns what a Thread started as
// administrator makes. No other account can put either name on its own pipe.
func ours(owner *windows.SID) bool {
	me, err := windows.GetCurrentProcessToken().GetTokenUser()
	return err == nil && owner != nil && (owner.Equals(me.User.Sid) || owner.IsWellKnown(windows.WinBuiltinAdministratorsSid))
}
