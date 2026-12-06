package jobs

import (
	"sync"
	"time"

	"github.com/google/uuid"
)

type Status string

const (
	StatusRunning Status = "running"
	StatusDone    Status = "done"
	StatusFailed  Status = "failed"
)

type Job struct {
	ID         string `json:"id"`
	UserID     string `json:"userId"`
	Type       string `json:"type"`
	Title      string `json:"title"`
	Status     Status `json:"status"`
	Progress   int    `json:"progress"`
	Message    string `json:"message,omitempty"`
	ResultPath string `json:"resultPath,omitempty"`
	Error      string `json:"error,omitempty"`
	CreatedAt  string `json:"createdAt"`
	UpdatedAt  string `json:"updatedAt"`
}

type Manager struct {
	mu          sync.RWMutex
	jobs        map[string]*Job
	order       []string
	subscribers map[string]map[chan Job]struct{}
}

func NewManager() *Manager {
	return &Manager{
		jobs:        make(map[string]*Job),
		subscribers: make(map[string]map[chan Job]struct{}),
	}
}

func (m *Manager) Start(userID, jobType, title string) *Job {
	now := time.Now().UTC().Format(time.RFC3339)
	j := &Job{
		ID:        uuid.NewString(),
		UserID:    userID,
		Type:      jobType,
		Title:     title,
		Status:    StatusRunning,
		Progress:  0,
		CreatedAt: now,
		UpdatedAt: now,
	}

	m.mu.Lock()
	m.jobs[j.ID] = j
	m.order = append(m.order, j.ID)
	// Keep last 100 jobs in memory.
	if len(m.order) > 100 {
		old := m.order[0]
		m.order = m.order[1:]
		delete(m.jobs, old)
	}
	cp := *j
	m.mu.Unlock()

	m.broadcast(cp)
	return &cp
}

func (m *Manager) UpdateProgress(id string, pct int, msg string) {
	if pct < 0 {
		pct = 0
	}
	if pct > 100 {
		pct = 100
	}
	m.mu.Lock()
	j, ok := m.jobs[id]
	if !ok {
		m.mu.Unlock()
		return
	}
	j.Progress = pct
	if msg != "" {
		j.Message = msg
	}
	j.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	cp := *j
	m.mu.Unlock()

	m.broadcast(cp)
}

func (m *Manager) Complete(id, resultPath, msg string) {
	m.mu.Lock()
	j, ok := m.jobs[id]
	if !ok {
		m.mu.Unlock()
		return
	}
	j.Status = StatusDone
	j.Progress = 100
	j.ResultPath = resultPath
	j.Message = msg
	j.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	cp := *j
	m.mu.Unlock()

	m.broadcast(cp)
}

func (m *Manager) Fail(id string, errMsg string) {
	m.mu.Lock()
	j, ok := m.jobs[id]
	if !ok {
		m.mu.Unlock()
		return
	}
	j.Status = StatusFailed
	j.Error = errMsg
	j.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	cp := *j
	m.mu.Unlock()

	m.broadcast(cp)
}

func (m *Manager) ListForUser(userID string) []Job {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]Job, 0)
	for i := len(m.order) - 1; i >= 0; i-- {
		if j, ok := m.jobs[m.order[i]]; ok && j.UserID == userID {
			out = append(out, *j)
		}
	}
	return out
}

func (m *Manager) Subscribe(userID string) chan Job {
	ch := make(chan Job, 32)
	m.mu.Lock()
	if m.subscribers[userID] == nil {
		m.subscribers[userID] = make(map[chan Job]struct{})
	}
	m.subscribers[userID][ch] = struct{}{}
	m.mu.Unlock()
	return ch
}

func (m *Manager) Unsubscribe(userID string, ch chan Job) {
	m.mu.Lock()
	if subs := m.subscribers[userID]; subs != nil {
		delete(subs, ch)
		if len(subs) == 0 {
			delete(m.subscribers, userID)
		}
	}
	m.mu.Unlock()
	close(ch)
}

func (m *Manager) broadcast(job Job) {
	m.mu.RLock()
	subs := m.subscribers[job.UserID]
	for ch := range subs {
		select {
		case ch <- job:
		default:
		}
	}
	m.mu.RUnlock()
}
