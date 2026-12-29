# Watching from outside your home

Peebee itself speaks plain HTTP, which anyone on the way can read. So put a small program in front of it that speaks HTTPS:
Caddy or nginx. Caddy is the easier one, because it gets the certificate by itself.

**Do you need this?** If only you and your family watch from elsewhere, a VPN such as WireGuard or Tailscale is safer, and
nothing of this page is needed. With HTTPS as described here, anyone on the internet can reach the sign-in page.

## Before you start

1. **Make your account first.** The first visitor of a new server can make the administrator's account.
2. **Give everybody a good password.** Strangers can try to guess them from now on.
3. **You need a name** that leads to your home, such as `films.example.com`: your own domain, or one from a dynamic DNS service.
4. **In your router,** forward the ports 80 and 443 to the computer with Caddy or nginx. Don't forward Peebee's own port, 8096.

## Caddy

Install it with `sudo apt install caddy`, or as [its own page](https://caddyserver.com/docs/install) says. Put this into
`/etc/caddy/Caddyfile`, in place of what is there, with your own name:

```caddy
films.example.com {
    reverse_proxy 127.0.0.1:8096
}
```

Then run `sudo systemctl reload caddy`. After about a minute, `https://films.example.com` shows Peebee.

## nginx

You need a certificate first, for example from Let's Encrypt with [certbot](https://certbot.eff.org). Then put this into
`/etc/nginx/conf.d/peebee.conf`, with your own name and the places of your certificate:

```nginx
server {
    listen 443 ssl;
    server_name films.example.com;
    ssl_certificate /etc/letsencrypt/live/films.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/films.example.com/privkey.pem;

    # Posters that you upload are larger than nginx allows by itself.
    client_max_body_size 12m;

    location / {
        proxy_pass http://127.0.0.1:8096;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        # Peebee has to know who is at home and who isn't.
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        # Apps hear at once what happens on the server.
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $http_connection;
        # Films go straight through, and not onto nginx's disk first.
        proxy_buffering off;
    }
}
```

Then run `sudo nginx -t && sudo systemctl reload nginx`.

## If the proxy is on another computer

Peebee then has to be told, or it counts everyone through the proxy as the same address when rate-limiting wrong passwords:

1. Add `--public --proxy 192.168.1.2` to `PEEBEE_OPTIONS` in `/etc/peebee.conf`, with the address of the computer with
   Caddy or nginx. Then run `sudo systemctl restart peebee`.
2. In Caddy's or nginx's settings, write the address of Peebee's computer in place of `127.0.0.1`.

A proxy on the same computer needs neither. Peebee trusts only `127.0.0.1` and `--proxy` addresses for `X-Forwarded-For` rate-limit attribution.

## When it doesn't work

- **"502":** Caddy or nginx can't reach Peebee. Does `curl http://127.0.0.1:8096/System/Ping` answer on that computer?
  Did the installer print another port than 8096?
- **It works at home and not outside,** or the other way round: the router. Try it with a phone that isn't in your Wi-Fi.
- **No certificate:** ports 80 and 443 have to lead to Caddy. `journalctl -u caddy` says what is wrong.
- **Someone who may only watch from home can't, though they are there:** they came in through the name from outside. At home,
  use Peebee's own address, such as `http://192.168.1.20:8096`, which needs `--public`. Whoever comes through Tailscale
  counts as away, too.
