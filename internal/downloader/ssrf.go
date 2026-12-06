package downloader

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"
)

var (
	ErrInvalidURL     = errors.New("invalid or unsupported URL (only http:// and https:// are allowed)")
	ErrBlockedAddress = errors.New("target address is blocked by SSRF protection (private, loopback, or cloud metadata IP)")
)

var restrictedPrefixes = mustParsePrefixes([]string{
	"0.0.0.0/8",
	"10.0.0.0/8",
	"100.64.0.0/10",    // CGNAT / Tailscale
	"127.0.0.0/8",      // Loopback
	"169.254.0.0/16",   // Link-local & AWS/GCP/Azure/DO cloud metadata
	"172.16.0.0/12",    // Private RFC1918
	"192.0.0.0/24",     // IETF protocol assignments
	"192.0.2.0/24",     // TEST-NET-1
	"192.168.0.0/16",   // Private RFC1918
	"198.18.0.0/15",    // Benchmarking
	"198.51.100.0/24",  // TEST-NET-2
	"203.0.113.0/24",   // TEST-NET-3
	"224.0.0.0/4",      // Multicast
	"240.0.0.0/4",      // Reserved / Broadcast
	"::/128",           // Unspecified
	"::1/128",          // Loopback
	"fc00::/7",         // Unique local IPv6
	"fe80::/10",        // Link-local IPv6
	"ff00::/8",         // Multicast IPv6
	"100::/64",         // Discard prefix
})

func mustParsePrefixes(list []string) []netip.Prefix {
	out := make([]netip.Prefix, 0, len(list))
	for _, s := range list {
		p, err := netip.ParsePrefix(s)
		if err == nil {
			out = append(out, p)
		}
	}
	return out
}

func isRestrictedIP(ip net.IP) bool {
	if ip == nil {
		return true
	}
	addr, ok := netip.AddrFromSlice(ip)
	if !ok {
		return true
	}
	// Unmap IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1 -> 127.0.0.1)
	addr = addr.Unmap()
	if addr.IsLoopback() || addr.IsPrivate() || addr.IsLinkLocalUnicast() || addr.IsLinkLocalMulticast() || addr.IsMulticast() || addr.IsUnspecified() {
		return true
	}
	for _, p := range restrictedPrefixes {
		if p.Contains(addr) {
			return true
		}
	}
	return false
}

// ValidateURL verifies scheme, hostname, and (unless allowPrivateIPs is true) ensures
// all resolved IPs are public routable addresses.
func ValidateURL(ctx context.Context, rawURL string, allowPrivateIPs bool) (*url.URL, error) {
	rawURL = strings.TrimSpace(rawURL)
	if rawURL == "" || len(rawURL) > 4096 {
		return nil, ErrInvalidURL
	}
	u, err := url.Parse(rawURL)
	if err != nil {
		return nil, ErrInvalidURL
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return nil, ErrInvalidURL
	}
	if u.User != nil {
		return nil, ErrInvalidURL
	}
	host := strings.TrimSpace(u.Hostname())
	if host == "" {
		return nil, ErrInvalidURL
	}
	if allowPrivateIPs {
		return u, nil
	}

	if ip := net.ParseIP(host); ip != nil {
		if isRestrictedIP(ip) {
			return nil, ErrBlockedAddress
		}
		return u, nil
	}

	rctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	addrs, err := net.DefaultResolver.LookupIPAddr(rctx, host)
	if err != nil || len(addrs) == 0 {
		return nil, fmt.Errorf("failed to resolve host %q: %w", host, err)
	}
	for _, a := range addrs {
		if isRestrictedIP(a.IP) {
			return nil, ErrBlockedAddress
		}
	}
	return u, nil
}

// NewSafeHTTPClient builds an HTTP client that blocks private/metadata IPs on every
// TCP dial (preventing DNS rebinding) and on every redirect hop.
func NewSafeHTTPClient(allowPrivateIPs bool, timeout time.Duration) *http.Client {
	dialer := &net.Dialer{
		Timeout:   20 * time.Second,
		KeepAlive: 30 * time.Second,
	}

	transport := &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		MaxIdleConns:          16,
		IdleConnTimeout:       60 * time.Second,
		TLSHandshakeTimeout:   15 * time.Second,
		ExpectContinueTimeout: 2 * time.Second,
		ResponseHeaderTimeout: 30 * time.Second,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, err
			}
			if allowPrivateIPs {
				return dialer.DialContext(ctx, network, addr)
			}

			if ip := net.ParseIP(host); ip != nil {
				if isRestrictedIP(ip) {
					return nil, ErrBlockedAddress
				}
				return dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
			}

			ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
			if err != nil || len(ips) == 0 {
				return nil, fmt.Errorf("resolve %s: %w", host, err)
			}
			var safeIP net.IP
			for _, a := range ips {
				if isRestrictedIP(a.IP) {
					return nil, ErrBlockedAddress
				}
				if safeIP == nil {
					safeIP = a.IP
				}
			}
			// Dial the exact verified IP literal to eliminate DNS rebinding TOCTOU.
			return dialer.DialContext(ctx, network, net.JoinHostPort(safeIP.String(), port))
		},
	}

	return &http.Client{
		Transport: transport,
		Timeout:   timeout,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 10 {
				return errors.New("stopped after 10 redirects")
			}
			if _, err := ValidateURL(req.Context(), req.URL.String(), allowPrivateIPs); err != nil {
				return err
			}
			// Strip sensitive headers on cross-origin redirects.
			if len(via) > 0 {
				prev := via[len(via)-1].URL
				if !strings.EqualFold(prev.Host, req.URL.Host) {
					req.Header.Del("Authorization")
					req.Header.Del("Cookie")
				}
			}
			return nil
		},
	}
}

var allowedHeaderKeys = map[string]string{
	"referer":         "Referer",
	"user-agent":      "User-Agent",
	"cookie":          "Cookie",
	"authorization":   "Authorization",
	"origin":          "Origin",
	"accept":          "Accept",
	"accept-language": "Accept-Language",
}

// SanitizeHeaders filters user-supplied headers to an explicit allowlist and strips CR/LF.
func SanitizeHeaders(raw map[string]string) map[string]string {
	if len(raw) == 0 {
		return nil
	}
	clean := make(map[string]string)
	for k, v := range raw {
		canon, ok := allowedHeaderKeys[strings.ToLower(strings.TrimSpace(k))]
		if !ok {
			continue
		}
		if strings.ContainsAny(v, "\r\n\x00") {
			continue
		}
		v = strings.TrimSpace(v)
		if v == "" || len(v) > 4096 {
			continue
		}
		clean[canon] = v
	}
	if len(clean) == 0 {
		return nil
	}
	return clean
}
