// mock-license-api is a local dev server for license activation (§11).
//
//	go run ./tools/mock-license-api
package main

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"log"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

const devPrivB64 = "7FJl75hZ2hN/pMTPv3Y8NxUyq0vQ5u6qL6+cUCcycTQQ0x14YZLBo6y2bav6q3t76SzOgFdG39YsPb6UydqfMw=="

type licenseRec struct {
	Plan   string
	Email  string
	MaxDev int
}

type deviceRec struct {
	LicenseID string
	DeviceID  string
	Name      string
	Platform  string
	LastSeen  int64
	Active    bool
}

var (
	mu       sync.Mutex
	licenses = map[string]licenseRec{
		// Canonical dev keys (see internal/license/devkeys.go)
		"BP-FREE-DEV00-DEV01-DEV02-DEV03": {Plan: "free", Email: "dev-free@bigphant.local", MaxDev: 2},
		"BP-PRO-DEV00-DEV01-DEV02-DEV03":  {Plan: "pro", Email: "dev-pro@bigphant.local", MaxDev: 2},
		// Legacy dev keys
		"BP-FREE-7H2KQ-9MZRX-4PNCV-8TJBW": {Plan: "free", Email: "free@example.com", MaxDev: 2},
		"BP-PRO-2GXAR-K5HQN-9VTYM-3PCFD":  {Plan: "pro", Email: "pro@example.com", MaxDev: 2},
	}
	devices []deviceRec
	issued  = map[string]string{} // email -> key
)

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8787"
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/license/activate", handleActivate)
	mux.HandleFunc("/license/validate", handleValidate)
	mux.HandleFunc("/license/revoke", handleDeactivate)
	mux.HandleFunc("/license/devices", handleDevices)
	mux.HandleFunc("/license/register", handleRegister)
	mux.HandleFunc("/license/latest-version", handleLatestVersion)
	log.Printf("mock license API on :%s", port)
	log.Printf("dev keys — Free: %s", "BP-FREE-DEV00-DEV01-DEV02-DEV03")
	log.Printf("dev keys — Pro:  %s", "BP-PRO-DEV00-DEV01-DEV02-DEV03")
	log.Fatal(http.ListenAndServe(":"+port, mux))
}

// writeJSON writes a success envelope ({"data":...}) with the given status
// (should be 2xx). Callers use writeError for failures.
func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"data": data})
}

// writeError writes a failure envelope ({"error":{code,message}}) with the
// given status (should be non-2xx). data is optional extra payload alongside
// the error, e.g. the device list on a 409 DeviceLimitReached.
func writeError(w http.ResponseWriter, status int, code, message string, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	env := map[string]any{"error": map[string]string{"code": code, "message": message}}
	if data != nil {
		env["data"] = data
	}
	_ = json.NewEncoder(w).Encode(env)
}

func handleRegister(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Email string `json:"email"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	if req.Email == "" {
		writeError(w, 400, "InvalidKey", "email required", nil)
		return
	}
	mu.Lock()
	key, ok := issued[req.Email]
	if !ok {
		key = "BP-FREE-DEV01-DEV02-DEV03-DEV04"
		licenses[key] = licenseRec{Plan: "free", Email: req.Email, MaxDev: 2}
		issued[req.Email] = key
	}
	mu.Unlock()
	log.Printf("registered %s -> %s", req.Email, key)
	writeJSON(w, 200, map[string]string{"message": "check email (dev: use key " + key + ")"})
}

func handleActivate(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Key        string `json:"key"`
		DeviceID   string `json:"device_id"`
		DeviceMeta struct {
			Name string `json:"name"`
		} `json:"device_meta"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	lic, ok := licenses[normalizeKey(req.Key)]
	if !ok {
		writeError(w, 404, "InvalidKey", "unknown license key", nil)
		return
	}
	mu.Lock()
	defer mu.Unlock()
	for i := range devices {
		if devices[i].LicenseID == req.Key && devices[i].DeviceID == req.DeviceID && devices[i].Active {
			tok, _ := signToken(req.Key, lic, req.DeviceID)
			writeJSON(w, 200, map[string]any{"token": tok})
			return
		}
	}
	active := 0
	var activeList []deviceRec
	for _, d := range devices {
		if d.LicenseID == req.Key && d.Active {
			active++
			activeList = append(activeList, d)
		}
	}
	if active >= lic.MaxDev {
		devs := make([]map[string]any, 0, len(activeList))
		for _, d := range activeList {
			devs = append(devs, map[string]any{
				"device_id": d.DeviceID, "name": d.Name, "platform": d.Platform, "last_seen_at": d.LastSeen,
			})
		}
		writeError(w, 409, "DeviceLimitReached", "device limit reached", map[string]any{"devices": devs})
		return
	}
	devices = append(devices, deviceRec{
		LicenseID: req.Key, DeviceID: req.DeviceID,
		Name: req.DeviceMeta.Name, Platform: "darwin", LastSeen: time.Now().Unix(), Active: true,
	})
	tok, err := signToken(req.Key, lic, req.DeviceID)
	if err != nil {
		writeError(w, 500, "ServerError", err.Error(), nil)
		return
	}
	writeJSON(w, 200, map[string]string{"token": tok})
}

// handleValidate additionally echoes a QA-only support-paywall signal
// (docs/specs/license-api-production.md) when SUPPORT_PAYWALL_STAGE is set,
// e.g. `SUPPORT_PAYWALL_STAGE=imminent_expiration go run ./tools/mock-license-api`.
// SUPPORT_ENDS_AT (unix seconds) overrides the default of "5 days from now".
// Unset (the default) means both fields come back null, like production for
// an account with no support window.
func handleValidate(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Token    string `json:"token"`
		DeviceID string `json:"device_id"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	claims, err := parseToken(req.Token)
	if err != nil {
		writeError(w, 403, "Revoked", "invalid token", nil)
		return
	}
	key := claims["license_key"].(string)
	lic, ok := licenses[normalizeKey(key)]
	if !ok {
		writeError(w, 403, "Revoked", "license not found", nil)
		return
	}
	tok, err := signToken(key, lic, req.DeviceID)
	if err != nil {
		writeError(w, 500, "ServerError", err.Error(), nil)
		return
	}
	resp := map[string]any{"token": tok}
	if stage := os.Getenv("SUPPORT_PAYWALL_STAGE"); stage != "" {
		resp["support_paywall_stage"] = stage
		if raw := os.Getenv("SUPPORT_ENDS_AT"); raw != "" {
			if secs, err := strconv.ParseInt(raw, 10, 64); err == nil {
				resp["support_ends_at"] = secs
			}
		} else {
			resp["support_ends_at"] = time.Now().Add(5 * 24 * time.Hour).Unix()
		}
	}
	writeJSON(w, 200, resp)
}

func handleDeactivate(w http.ResponseWriter, r *http.Request) {
	var req struct {
		LicenseKey string `json:"licenseKey"`
		DeviceID   string `json:"deviceId"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	mu.Lock()
	defer mu.Unlock()
	for i := range devices {
		if devices[i].LicenseID == req.LicenseKey && devices[i].DeviceID == req.DeviceID {
			devices[i].Active = false
		}
	}
	writeJSON(w, 200, nil)
}

func handleDevices(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Key string `json:"key"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	mu.Lock()
	defer mu.Unlock()
	var list []map[string]any
	for _, d := range devices {
		if d.LicenseID == req.Key && d.Active {
			list = append(list, map[string]any{
				"device_id": d.DeviceID, "name": d.Name, "platform": d.Platform, "last_seen_at": d.LastSeen,
			})
		}
	}
	writeJSON(w, 200, list)
}

// handleLatestVersion serves docs/specs/update-check.md §3. The canned
// response is overridable via LATEST_VERSION/LATEST_URL/LATEST_NOTES so QA
// can exercise the pill without redeploying anything. LATEST_VERSION unset
// (or "0.0.0") means "nothing newer" — the client compares versions itself.
func handleLatestVersion(w http.ResponseWriter, r *http.Request) {
	version := os.Getenv("LATEST_VERSION")
	if version == "" {
		version = "0.0.0"
	}
	url := os.Getenv("LATEST_URL")
	if url == "" {
		url = "https://bigphant.app/download"
	}
	notes := os.Getenv("LATEST_NOTES")
	if notes == "" {
		notes = "- New maintenance menu\n- Bug fixes"
	}
	writeJSON(w, 200, map[string]any{
		"version":      version,
		"url":          url,
		"notes":        notes,
		"published_at": time.Now().Unix(),
	})
}

func normalizeKey(k string) string { return strings.ToUpper(strings.TrimSpace(k)) }

func featuresFor(plan string) map[string]any {
	if plan == "pro" {
		return map[string]any{"max_connections": -1, "export": true, "backup": true, "modify_schema": true, "ai": true}
	}
	return map[string]any{"max_connections": 2, "export": false, "backup": false, "modify_schema": false, "ai": false}
}

func signToken(key string, lic licenseRec, deviceID string) (string, error) {
	privBytes, _ := base64.StdEncoding.DecodeString(devPrivB64)
	priv := ed25519.PrivateKey(privBytes)
	now := time.Now()
	exp := now.Add(365 * 24 * time.Hour)
	if lic.Plan == "free" {
		exp = now.Add(10 * 365 * 24 * time.Hour)
	}
	claims := jwt.MapClaims{
		"sub":               "lic_dev",
		"plan":              lic.Plan,
		"email":             lic.Email,
		"device_id":         deviceID,
		"issued_at":         now.Unix(),
		"iat":               now.Unix(),
		"exp":               exp.Unix(),
		"features":          featuresFor(lic.Plan),
		"max_devices":       lic.MaxDev,
		"last_validated_at": now.Unix(),
		"license_key":       key,
	}
	return jwt.NewWithClaims(jwt.SigningMethodEdDSA, claims).SignedString(priv)
}

func parseToken(tok string) (jwt.MapClaims, error) {
	pubBytes, _ := base64.StdEncoding.DecodeString("ENMdeGGSwaOstm2r+qt7e+kszoBXRt/WLD2+lMnanzM=")
	pub := ed25519.PublicKey(pubBytes)
	parsed, err := jwt.Parse(tok, func(t *jwt.Token) (any, error) { return pub, nil })
	if err != nil {
		return nil, err
	}
	return parsed.Claims.(jwt.MapClaims), nil
}
