package license

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"time"
)

// Device describes an activated device returned by the API.
type Device struct {
	DeviceID   string `json:"device_id"`
	Name       string `json:"name"`
	Platform   string `json:"platform"`
	LastSeenAt int64  `json:"last_seen_at"`
}

// Client calls the license HTTPS API (black box per §7).
type Client struct {
	base   string
	http   *http.Client
	device string
	meta   DeviceMeta
}

func NewClient(deviceID string, meta DeviceMeta) *Client {
	return &Client{
		base:   APIBase,
		http:   &http.Client{Timeout: 30 * time.Second},
		device: deviceID,
		meta:   meta,
	}
}

// apiEnvelope is the response body shape. Success/failure is carried by the
// HTTP status code (2xx vs not), not a body field — see
// docs/specs/license-api-production.md §1.
type apiEnvelope struct {
	Data  json.RawMessage `json:"data"`
	Error *apiError       `json:"error"`
}

type apiError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type activateReq struct {
	Key        string     `json:"licenseKey"`
	DeviceID   string     `json:"deviceId"`
	DeviceMeta DeviceMeta `json:"device_meta"`
}

type activateData struct {
	Token   string   `json:"token"`
	Devices []Device `json:"devices,omitempty"`
}

type validateReq struct {
	LicenseKey string `json:"licenseKey"`
	DeviceID   string `json:"deviceId"`
}

// SupportPaywallStage tells the client how close a device is to losing its
// updates/support entitlement, so it can escalate the renewal nudge before
// the subscription itself lapses (which is instead governed by exp/Expired,
// see docs/specs/license-api-production.md §5.2-5.3).
type SupportPaywallStage string

const (
	// SupportPaywallNone means the field was null: either >30 days of
	// support remain, or the account has no support_ends_at at all.
	SupportPaywallNone           SupportPaywallStage = ""
	SupportPaywallPreExpiration  SupportPaywallStage = "pre_expiration"
	SupportPaywallImminent       SupportPaywallStage = "imminent_expiration"
	SupportPaywallPostExpiration SupportPaywallStage = "post_expiration"
	SupportPaywallExpired        SupportPaywallStage = "expired"
)

type validateData struct {
	Token               string  `json:"token"`
	SupportPaywallStage *string `json:"support_paywall_stage"`
	SupportEndsAt       *int64  `json:"support_ends_at"`
}

type registerReq struct {
	Email    string `json:"email"`
	DeviceID string `json:"deviceId"`
}

type revokeReq struct {
	LicenseKey string `json:"licenseKey"`
	DeviceID   string `json:"deviceId"`
}

type devicesReq struct {
	Key string `json:"key"`
}

// APIError is a license API failure with a machine code.
type APIError struct {
	Code    string
	Message string
	Devices []Device
}

// Error formats as "CODE: message", matching apperror.Error so the frontend's
// parseAppError can pull the code back out of the Wails-serialized string.
func (e *APIError) Error() string {
	if e.Code != "" {
		return fmt.Sprintf("%s: %s", e.Code, e.Message)
	}
	return e.Message
}

func (c *Client) Activate(key string) (token string, devices []Device, err error) {
	body, _ := json.Marshal(activateReq{Key: key, DeviceID: c.device, DeviceMeta: c.meta})
	var env apiEnvelope
	if err := c.post("/license/activate", body, &env); err != nil {
		return "", nil, err
	}
	var data activateData
	if err := json.Unmarshal(env.Data, &data); err != nil {
		return "", nil, err
	}
	return data.Token, data.Devices, nil
}

// ValidateResult is the parsed response of a successful /license/validate
// call: a fresh token plus the support-paywall signal (§ SupportPaywallStage).
type ValidateResult struct {
	Token               string
	SupportPaywallStage SupportPaywallStage
	SupportEndsAt       int64
}

func (c *Client) Validate(key string) (ValidateResult, error) {
	body, _ := json.Marshal(validateReq{LicenseKey: key, DeviceID: c.device})
	var env apiEnvelope
	if err := c.post("/license/validate", body, &env); err != nil {
		return ValidateResult{}, err
	}
	var data validateData
	if err := json.Unmarshal(env.Data, &data); err != nil {
		return ValidateResult{}, err
	}
	result := ValidateResult{Token: data.Token}
	if data.SupportPaywallStage != nil {
		result.SupportPaywallStage = SupportPaywallStage(*data.SupportPaywallStage)
	}
	if data.SupportEndsAt != nil {
		result.SupportEndsAt = *data.SupportEndsAt
	}
	return result, nil
}

func (c *Client) RequestFreeKey(email string) error {
	body, _ := json.Marshal(registerReq{Email: email, DeviceID: c.device})
	var env apiEnvelope
	return c.post("/license/register", body, &env)
}

func (c *Client) Deactivate(key string, targetDeviceID string) error {
	target := targetDeviceID
	if target == "" {
		target = c.device
	}
	body, _ := json.Marshal(revokeReq{LicenseKey: key, DeviceID: target})
	var env apiEnvelope
	return c.post("/license/revoke", body, &env)
}

func (c *Client) ListDevices(key string) ([]Device, error) {
	body, _ := json.Marshal(devicesReq{Key: key})
	var env apiEnvelope
	if err := c.post("/license/devices", body, &env); err != nil {
		return nil, err
	}
	var list []Device
	if err := json.Unmarshal(env.Data, &list); err != nil {
		return nil, err
	}
	return list, nil
}

// nestErrorBody is the flat shape Nest's default exception filter actually
// returns (`{"statusCode":403,"message":"...","error":"Forbidden"}`), as
// opposed to the documented `{"error":{"code":...,"message":...}}` envelope.
// `message` may be a single string or (on validation-pipe failures) an array
// of strings. Some handlers also inline extra data (e.g. `devices`) at the
// top level of this same body.
type nestErrorBody struct {
	Message json.RawMessage `json:"message"`
	Error   string          `json:"error"`
	Devices []Device        `json:"devices,omitempty"`
}

func (b nestErrorBody) messageText() string {
	var s string
	if err := json.Unmarshal(b.Message, &s); err == nil {
		return s
	}
	var list []string
	if err := json.Unmarshal(b.Message, &list); err == nil {
		return strings.Join(list, "; ")
	}
	return string(b.Message)
}

// codeForStatus maps an HTTP status to the semantic error code the app
// understands (docs/specs/license-api-production.md §1 table), used when the
// body doesn't carry an explicit error.code (i.e. always, against the real
// API — see messageText/nestErrorBody above).
func codeForStatus(status int) string {
	switch status {
	case http.StatusNotFound:
		return "InvalidKey"
	case http.StatusConflict:
		return "DeviceLimitReached"
	case http.StatusForbidden:
		return "Revoked"
	case http.StatusPaymentRequired:
		return "Expired"
	default:
		return ""
	}
}

// post issues the request and reports success/failure from the HTTP status
// code alone (docs/specs/license-api-production.md §1):
//   - 2xx            -> success; out is populated from the response body.
//   - >= 500         -> ServerError (client enters offline grace).
//   - 409 + DeviceLimitReached -> carries data.devices for the seat picker.
//   - any other non-2xx -> APIError built from the body's error object, or
//     (the real API's actual shape) from the flat Nest exception body with
//     the code inferred from the status.
func (c *Client) post(path string, body []byte, out *apiEnvelope) error {
	req, err := http.NewRequest(http.MethodPost, c.base+path, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return &APIError{Code: "NetworkError", Message: err.Error()}
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return err
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		log.Printf("license api: POST %s req=%s -> %d resp=%s", c.base+path, body, resp.StatusCode, raw)
		if resp.StatusCode >= 500 {
			return &APIError{Code: "ServerError", Message: string(raw)}
		}
		var env apiEnvelope
		if err := json.Unmarshal(raw, &env); err == nil && env.Error != nil && env.Error.Code != "" {
			if resp.StatusCode == http.StatusConflict && env.Error.Code == "DeviceLimitReached" {
				var data activateData
				_ = json.Unmarshal(env.Data, &data)
				return &APIError{Code: env.Error.Code, Message: env.Error.Message, Devices: data.Devices}
			}
			return &APIError{Code: env.Error.Code, Message: env.Error.Message}
		}
		var flat nestErrorBody
		_ = json.Unmarshal(raw, &flat)
		return &APIError{Code: codeForStatus(resp.StatusCode), Message: flat.messageText(), Devices: flat.Devices}
	}

	if err := json.Unmarshal(raw, out); err != nil {
		return fmt.Errorf("license api: %w", err)
	}
	return nil
}
