package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net"
	"os"
	"sync"
	"time"
)

var (
	// Nothing was sent.
	errClosed = errors.New("nobody on the pipe")
	errSlow   = errors.New("no handshake in time")
	errUnsent = errors.New("taken back by the AI app before sending")
	// The call may have arrived.
	errLost      = errors.New("pipe lost after sending")
	errPending   = errors.New("sent, but no answer in time")
	errTakenBack = errors.New("taken back by the AI app after sending")
)

// link reaches the open Thread when a tool is called and lets go when nobody needs it, so Thread can
// be closed, updated and opened again while the AI app keeps running. It holds no task data and
// decides nothing about permissions.
type link struct {
	folder     string
	connection string
	app        func() client
	dial       func(ctx context.Context, pipe string) (net.Conn, error)
	greetWait  time.Duration // connect and handshake together; also how long to look for Thread again
	answerWait time.Duration // one call; under the 60 s after which AI apps give up on their own
	idleWait   time.Duration

	mu     sync.Mutex
	live   *pipe
	trying *attempt
}

// attempt is one search for Thread. Calls that come while it runs share it and its outcome, a failure
// too: with a Thread that hangs, each of them would otherwise wait for its own in turn.
type attempt struct {
	patient bool          // under link.mu
	done    chan struct{} // closed once pipe or err is set
	pipe    *pipe
	err     error
}

// pipe is one proven connection. Several calls share it; answers are matched by id.
type pipe struct {
	conn net.Conn
	idle time.Duration

	send sync.Mutex

	mu      sync.Mutex
	waiting map[string]chan frame
	users   int
	rest    *time.Timer
	gone    chan struct{} // closed together with conn
}

// answer is what the AI app gets for a call.
type answer struct {
	text   string
	data   json.RawMessage
	failed bool
	ask    *question // in place of all that: the user is to be asked first
}

func refused(text string) answer { return answer{text: text, failed: true} }

// consent is what goes with a call: whether the AI app can ask its user, and what the user said.
type consent struct {
	chat  bool
	asked *asked
}

func answerOf(f frame) answer { return answer{f.Text, f.Data, f.Error, f.Ask} }

func (l *link) call(ctx context.Context, tool string, changes bool, args json.RawMessage, with consent) answer {
	args, err := tidy(args)
	if err != nil {
		return refused(sayBadArguments)
	}
	ctx, stop := context.WithTimeout(ctx, l.answerWait)
	defer stop()
	for retry := false; ; retry = true {
		id := randomHex(16)
		got, err := l.ask(ctx, frame{T: "call", ID: id, Tool: tool, Args: args, Chat: with.chat, Asked: with.asked}, retry)
		switch {
		case err == nil:
			return answerOf(got)
		case changes && errors.Is(err, errPending):
			return refused(sayMaybeLater)
		case changes && errors.Is(err, errTakenBack):
			return refused(sayMaybeDone)
		case !errors.Is(err, errLost):
			return refused(sentence(err))
		}
		// The pipe broke with the call on its way. Reading again does no harm. A change must not be
		// made twice, so ask Thread by its number first.
		if changes {
			verdict, err := l.ask(ctx, frame{T: "check", ID: id}, true)
			switch {
			case errors.Is(err, errUnsent), errors.Is(err, errTakenBack):
				return refused(sayMaybeDone)
			case err != nil:
				return refused(sayLost)
			case takenBack(verdict):
				return refused(saySlow)
			case verdict.State == "applied" && verdict.Text == "" && verdict.Data == nil:
				return answer{text: sayApplied}
			case verdict.State == "applied":
				return answerOf(verdict)
			case verdict.State != "not_applied":
				return refused(sayUnknown)
			case verdict.Data != nil || verdict.Ask != nil:
				return answerOf(verdict) // it was answered, for example the user said no
			}
		}
		if retry {
			return refused(sayBroken)
		}
	}
}

// ask sends one frame and waits for the answer with its id.
func (l *link) ask(ctx context.Context, message frame, patient bool) (frame, error) {
	data, err := encodeFrame(message, maxFrame)
	if err != nil {
		return frame{}, err
	}
	p, err := l.open(ctx, patient)
	if err != nil {
		return frame{}, err
	}
	defer p.release()
	reply := p.expect(message.ID)
	defer p.forget(message.ID)
	if p.write(data) != nil {
		return frame{}, errLost
	}
	select {
	case got := <-reply:
		return got, nil
	case <-p.gone:
		return p.last(reply)
	case <-ctx.Done():
	}
	if cancel, err := encodeFrame(frame{T: "cancel", ID: message.ID}, maxFrame); err == nil {
		p.write(cancel)
	}
	if errors.Is(ctx.Err(), context.Canceled) {
		return frame{}, errTakenBack // no time to lose: most AI apps do not read this answer any more
	}
	// Out of time. Thread answers a cancel at once when it had not started, so that is still worth a
	// moment: "nothing was changed" is better than "maybe".
	select {
	case got := <-reply:
		if message.T == "call" && takenBack(got) {
			return frame{}, errSlow // by this helper, not by the AI app
		}
		return got, nil
	case <-p.gone:
		return p.last(reply)
	case <-time.After(l.greetWait):
		return frame{}, errPending
	}
}

// takenBack: Thread's answer to a cancel of a call that had not started, or to a check of that call.
func takenBack(f frame) bool {
	var said struct {
		Error string `json:"error"`
	}
	return f.Error && json.Unmarshal(f.Data, &said) == nil && said.Error == "cancelled"
}

// open returns the live pipe or connects, within greetWait. Without patience Thread is either there or
// not. With it (after a lost answer) Thread may be starting again, so it is looked for until then.
func (l *link) open(ctx context.Context, patient bool) (*pipe, error) {
	if ctx.Err() != nil {
		return nil, unsent(ctx)
	}
	l.mu.Lock()
	if l.live != nil && l.live.acquire() {
		defer l.mu.Unlock()
		return l.live, nil
	}
	now := l.trying
	if now == nil {
		now = &attempt{done: make(chan struct{})}
		l.trying = now
		go l.search(now)
	}
	now.patient = now.patient || patient
	l.mu.Unlock()
	select {
	case <-ctx.Done():
		return nil, unsent(ctx)
	case <-now.done:
	}
	if now.err != nil {
		return nil, now.err
	}
	if !now.pipe.acquire() {
		return nil, errClosed // gone again already
	}
	return now.pipe, nil
}

func unsent(ctx context.Context) error {
	if errors.Is(ctx.Err(), context.Canceled) {
		return errUnsent
	}
	return errSlow
}

// search runs on its own clock: the call that began it may be taken back while others wait for it.
func (l *link) search(now *attempt) {
	ctx, stop := context.WithTimeout(context.Background(), l.greetWait)
	defer stop()
	for {
		var p *pipe
		to, err := readEndpoint(l.folder)
		if err == nil {
			p, err = l.connect(ctx, to)
		}
		over := err == nil || ctx.Err() != nil || errors.Is(err, errHelperOld) || errors.Is(err, errAppOld)
		if !over {
			// Thread may have started again between reading the file and connecting.
			if newer, err := readEndpoint(l.folder); err == nil && newer.pipe != to.pipe {
				continue
			}
		}
		l.mu.Lock()
		if !over && now.patient {
			l.mu.Unlock()
			select {
			case <-time.After(100 * time.Millisecond):
				continue
			case <-ctx.Done():
			}
			l.mu.Lock()
		}
		now.pipe, now.err, l.trying = p, err, nil
		if p != nil {
			l.live = p
		}
		l.mu.Unlock()
		close(now.done)
		if p != nil {
			p.release() // the calls that waited hold it now; without any, its idle clock starts
		}
		return
	}
}

// connect needs a context with a deadline.
func (l *link) connect(ctx context.Context, to endpoint) (*pipe, error) {
	conn, err := l.dial(ctx, to.pipe)
	if err != nil {
		switch {
		case errors.Is(err, errNotThread):
			return nil, err
		case ctx.Err() != nil:
			return nil, errSlow
		}
		return nil, errClosed
	}
	deadline, _ := ctx.Deadline()
	conn.SetDeadline(deadline)
	if err := handshake(conn, to.secret, l.connection, l.app()); err != nil {
		conn.Close()
		switch {
		case errors.Is(err, os.ErrDeadlineExceeded):
			return nil, errSlow
		case errors.Is(err, errNotThread), errors.Is(err, errFull), errors.Is(err, errHelperOld), errors.Is(err, errAppOld):
			return nil, err
		}
		return nil, errClosed
	}
	conn.SetDeadline(time.Time{})
	p := &pipe{conn: conn, idle: l.idleWait, waiting: map[string]chan frame{}, users: 1, gone: make(chan struct{})}
	go p.read()
	return p, nil
}

// announce connects once without a call, so Thread's window can say which AI app is connected as
// soon as that app starts the helper.
func (l *link) announce() {
	if p, err := l.open(context.Background(), false); err == nil {
		p.release()
	}
}

func (p *pipe) read() {
	for {
		message, err := readFrame(p.conn, maxFrame)
		if err != nil {
			p.close()
			return
		}
		if message.T != "result" && message.T != "checked" {
			continue // "bye" is followed by the end of the pipe; anything else is from a newer app
		}
		p.mu.Lock()
		if reply := p.waiting[message.ID]; reply != nil {
			delete(p.waiting, message.ID)
			reply <- message // never blocks: one slot, one answer
		}
		p.mu.Unlock()
	}
}

func (p *pipe) write(data []byte) error {
	p.send.Lock()
	defer p.send.Unlock()
	p.conn.SetWriteDeadline(time.Now().Add(3 * time.Second))
	_, err := p.conn.Write(data)
	if err != nil {
		p.close() // half a frame may be out; the next one would be read as its rest
	}
	return err
}

func (p *pipe) expect(id string) chan frame {
	reply := make(chan frame, 1)
	p.mu.Lock()
	p.waiting[id] = reply
	p.mu.Unlock()
	return reply
}

func (p *pipe) forget(id string) {
	p.mu.Lock()
	delete(p.waiting, id)
	p.mu.Unlock()
}

// last takes an answer that came in just before the pipe closed.
func (p *pipe) last(reply chan frame) (frame, error) {
	select {
	case got := <-reply:
		return got, nil
	default:
		return frame{}, errLost
	}
}

func (p *pipe) acquire() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	select {
	case <-p.gone:
		return false
	default:
	}
	p.users++
	if p.rest != nil {
		p.rest.Stop()
	}
	return true
}

// release starts the idle clock when the last user is done.
func (p *pipe) release() {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.users--; p.users == 0 {
		p.rest = time.AfterFunc(p.idle, func() {
			p.mu.Lock()
			defer p.mu.Unlock()
			if p.users == 0 {
				p.closeLocked()
			}
		})
	}
}

func (p *pipe) close() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.closeLocked()
}

func (p *pipe) closeLocked() {
	select {
	case <-p.gone:
	default:
		close(p.gone)
		p.conn.Close()
	}
}

// tidy rewrites the arguments as plain UTF-8: some AI apps send every Korean letter as a six-byte
// \u escape, which would make a call that is within Thread's limits too large for one frame.
func tidy(args json.RawMessage) (json.RawMessage, error) {
	if len(args) == 0 || string(args) == "null" {
		return json.RawMessage("{}"), nil
	}
	var value map[string]any
	decoder := json.NewDecoder(bytes.NewReader(args))
	decoder.UseNumber()
	if err := decoder.Decode(&value); err != nil {
		return nil, err
	}
	var out bytes.Buffer
	encoder := json.NewEncoder(&out)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(value); err != nil {
		return nil, err
	}
	return bytes.TrimSpace(out.Bytes()), nil
}
