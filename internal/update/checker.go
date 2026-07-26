// Package update checks the license API for a newer Bigphant release and
// caches the result in memory (docs/specs/update-check.md §4.2). It never
// returns an error to its callers — network failures, 5xx, and malformed
// responses are logged and treated as "no update info" so the check can
// never degrade the app.
package update

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"runtime"
	"sync"
	"time"

	"bigphant/internal/license"
)

// Release is the latest-release payload reported by the license API.
type Release struct {
	Version     string `json:"version"`
	URL         string `json:"url"`
	Notes       string `json:"notes"`
	PublishedAt int64  `json:"published_at"`
}

type latestVersionReq struct {
	Platform   string `json:"platform"`
	Arch       string `json:"arch"`
	AppVersion string `json:"app_version"`
}

type apiEnvelope struct {
	Data json.RawMessage `json:"data"`
}

// Checker polls license.APIBase + "/license/latest-version" and caches
// the last result. Safe for concurrent use.
type Checker struct {
	http           *http.Client
	currentVersion string

	mu        sync.RWMutex
	latest    *Release
	checkedAt time.Time
}

func NewChecker(currentVersion string) *Checker {
	return &Checker{
		http:           &http.Client{Timeout: 15 * time.Second},
		currentVersion: currentVersion,
	}
}

// Check performs the network request and updates the cache. Failures are
// logged and swallowed; the previous cached release (if any) is left
// untouched so a transient outage doesn't hide a previously-found update.
func (c *Checker) Check() {
	rel, err := c.fetch()
	c.mu.Lock()
	c.checkedAt = time.Now()
	if err == nil {
		c.latest = rel
	}
	c.mu.Unlock()
	if err != nil {
		log.Printf("bigphant: update check: %v", err)
	}
}

func (c *Checker) fetch() (*Release, error) {
	body, err := json.Marshal(latestVersionReq{
		Platform:   runtime.GOOS,
		Arch:       runtime.GOARCH,
		AppVersion: c.currentVersion,
	})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequest(http.MethodPost, license.APIBase+"/license/latest-version", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("update api: status %d", resp.StatusCode)
	}
	var env apiEnvelope
	if err := json.Unmarshal(raw, &env); err != nil {
		return nil, fmt.Errorf("update api: %w", err)
	}
	var rel Release
	if err := json.Unmarshal(env.Data, &rel); err != nil {
		return nil, fmt.Errorf("update api: %w", err)
	}
	return &rel, nil
}

// Latest returns the last cached release (nil if none fetched yet, or the
// most recent check failed and no prior success exists) and the time of the
// last check attempt (zero if none has run yet).
func (c *Checker) Latest() (*Release, time.Time) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.latest, c.checkedAt
}
