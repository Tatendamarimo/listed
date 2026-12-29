# Listed

Paste the DNS records Resend shows for your domain. Listed compares them with public DNS and tells you which are missing, which are wrong, what to change, and how long caches will take to catch up. No Resend account or API key is needed.

Independent project, not made by Resend.

## Why it asks three places

A wrong record and a correct record that has not spread yet look the same from outside, but need opposite responses: change something, or leave it alone. Listed asks the domain's own nameserver, which has no cache, as well as Cloudflare and Google.

| Your nameserver | Public resolvers | Result |
| --- | --- | --- |
| Correct | Correct | Correct |
| Correct | Old answer | Wait, with the time left on the cached answer |
| Wrong or missing | Anything | Needs a fix, with the cause and the steps |
| No answer | Agree | Judged on the public answers |
| No answer | No answer | Not checked. Never reported as missing |

## What it recognizes

- **Wrong place:** domain typed twice, record on the root domain, one level too high for a subdomain
- **MX:** wrong region, several regions, wrong priority, a competing mail server
- **CNAME (newer Resend domains):** proxied, blocked by other records, domain appended to the value
- **SPF:** several records, missing include, not an exact match, quotes stored as text
- **DKIM:** cut-off key, spaces in the key, SPF pasted in its place, an old key, extra records
- **DMARC:** a valid policy that differs from the suggestion passes

Input can be a copied table, one cell per line, Markdown, a zone file, or JSON from the Resend API.

## Run it

```sh
npm ci
npm run dev        # http://localhost:3000
npm test
```

## Deploy on Ubuntu with Docker and Nginx

```sh
docker compose up -d --build
curl -fsS http://127.0.0.1:3000/api/health

sudo cp deploy/nginx.conf /etc/nginx/sites-available/listed   # set your server_name
sudo ln -s /etc/nginx/sites-available/listed /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d listed.example.com
```

The server needs outbound HTTPS, plus UDP and TCP port 53 to reach nameservers. If port 53 is blocked, "Your nameserver" shows "No answer" and results rely on the public resolvers.

To roll back, check out the previous tag and run `docker compose up -d --build` again. There is no database.

## Design notes

- **A server, not a static page.** Browsers can reach public resolvers, but cannot query a nameserver directly.
- **`src/lib` has no framework code.** `check.ts` takes a `DnsClient`, so every diagnosis is tested without a network.
- **Nameserver addresses are untrusted.** A domain's owner chooses them, so private and reserved ranges are refused before connecting.
- **Rate limiting lives in Nginx.** The container binds to loopback. If you host it elsewhere, add a limit there first.
- **Logs hold outcomes only** (record type, status, diagnosis code, duration, DNS provider), never domains or values.

## Known limits

- Nameservers are contacted over IPv4 only.
- A record name delegated to a separate zone is judged on public answers.
- Region mistakes can be found only by comparison with the value you paste. Resend's own verification status is not visible from outside.
