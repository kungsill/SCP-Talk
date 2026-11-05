# External test deployment handoff

Prepared templates, not deployed or externally validated. Requires a Linux media
host, signaling TLS proxy/LB, public DNS and public CA certificates. No cloud
account, public endpoint, purchase or firewall changes were made by the lab.

Use `livekit.example.yaml` with LiveKit server 1.13.11. Keep the completed file
outside Git, mode 0600, and replace both credential placeholders with fresh
random credentials. Never reuse `.local/media/server.yaml` credentials or its
test CA. Use the real SCP Talk authenticated token service before allowing
external users; the synthetic local broker must remain loopback only.

The topology deliberately separates signaling HTTPS 443 from TURN/TLS 443:

| DNS | Destination | Purpose |
|---|---|---|
| talk.<domain> | TLS proxy/LB TCP 443 | SCP Talk website, API and realtime (Go server) |
| meet.<domain> | TLS proxy/LB TCP 443 | WSS, proxies to media host private TCP 7880 |
| turn.<domain> | Media host TCP 443 | TURN/TLS with public certificate |
| Media public IP | TCP 7881, UDP 7882 | ICE/TCP and ICE/UDP mux |
| Media public IP | UDP 3478 | TURN/UDP |

Do not bind Caddy and LiveKit TURN to the same host IP and TCP 443. A deployment
with one public IP needs an appropriate L4/SNI routing design instead of simply
running both templates there. Allow private 7880 only from the signaling proxy.
Do not copy the local lab's restricted peer CIDR allowances into this config.

Before accepting phase 0 externally:

1. Verify DNS and certificate hostname/chain without bypassing TLS errors.
2. Configure WSS endpoint and server credentials, then check membership-based
   join authorization. Keep API secrets off every client. The Go server now issues
   room tokens itself (`POST /api/v1/meetings/{id}/join`); set the same key/secret
   in its `SCP_LIVEKIT_*` variables and never run the lab broker externally.
3. Test Windows ↔ physical Android on different networks, including mobile data.
4. Verify selected candidate paths for direct UDP, ICE/TCP, TURN/UDP and TURN/TLS.
5. Block client UDP in an isolated test network and verify TURN/TLS still carries
   real audio/video. Do not change the user's normal network settings to do this.
6. Test reconnect, expired/wrong-room tokens and removed membership.
7. Record versions, date, device/network descriptions and sanitized results;
   never record room access tokens, passwords or private keys.

Official references: [deployment](https://docs.livekit.io/transport/self-hosting/deployment/)
and [ports](https://docs.livekit.io/transport/self-hosting/ports-firewall/).
