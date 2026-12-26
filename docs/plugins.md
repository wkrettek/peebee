# Plugins

A plugin is a small program that does something when something happens, such as sending you a message when a film
is finished. It is written in Lua, a small language made for this. Peebee comes without any, and Jellyfin's
own plugins don't run in it.

## Putting one in

A plugin is a folder. Try [tell-me](plugins/tell-me), which sends a message to your phone by way of
[ntfy.sh](https://ntfy.sh) when somebody has watched a film to its end:

1. Copy the folder `tell-me` into the folder `plugins` in Peebee's data folder, which is `/var/lib/peebee`
   if you installed it as a service. Make the folder `plugins` if it isn't there.
2. Beside it, make the file `plugins/tell-me.json`. This is what enables it. Choose a topic that nobody guesses,
   because whoever knows it can read along:

   ```json
   { "enabled": true, "settings": { "topic": "my-films-83hd72" } }
   ```

3. As a service, Peebee has to own them: `sudo chown -R peebee: /var/lib/peebee/plugins`.
4. Restart Peebee. Its log says what the plugin may do: `it hears who watches what, talks to ntfy.sh`.
5. In the ntfy app on your phone, subscribe to the same topic.

Another one is [new-films](plugins/new-films), which posts to a Discord channel when something new is in the library. Its
one setting is `webhook`, the address that Discord gives you.

Only put in plugins from people you trust with what they ask for. `plugin.toml` in the folder says what that is, and
a plugin can do nothing else: it can't read files, start programs, or reach a website that it doesn't name.

When Peebee first sees that you enabled a plugin, it writes down what the plugin wants, as `agreed`. If a new version wants
more than that, it stops until you enable it again: take the `agreed` line out, or use the request below. After five failures
in a row it is stopped too, and the log says why. To take one out, stop Peebee and delete the folder and its `.json` file.

In the web or Linux app, sign in as an administrator and open **Plugins** on the home screen. Read what a plugin
may do before choosing **Enable**. **Disable** turns it off and keeps its settings. If it stopped after repeated
errors, check the last error, fix the cause and disable it before enabling it again.

Scripts can use the same requests as with Jellyfin, as an administrator:
`GET /Plugins`, `POST /Plugins/ID/VERSION/Enable` and `Disable`, `GET` and `POST /Plugins/ID/Configuration`,
and `DELETE /Plugins/ID`.

### An address at home

A plugin can't reach your home network, even if it names an address there. To allow one, such as a chat server of
your own, add it to the plugin's `.json` file, written as in `plugin.toml`:

```json
{ "enabled": true, "home": ["192.168.1.20:8080"] }
```

## Writing one

A folder with two files is enough. `plugin.toml`:

```toml
name = "New films"
version = "1.0"
api = 1
about = "Tells a website when films come."

wants = ["library.changed"]

[needs]
web = ["example.com"]

[setting.greeting]
text = "What to say first"
default = "Look what is new"
```

`main.lua`:

```lua
function on.library_changed(e)
  for _, film in ipairs(e.new) do
    log(film.name)
  end
  web.post("https://example.com/new", { text = settings.greeting, films = e.new })
end
```

A changed file counts from the next event on, so there is no need to restart. A new folder is seen after a restart.

### What it can hear

| `wants` | Function | What `e` has |
|---|---|---|
| `film.started`, `film.stopped` | `on.film_started(e)`, `on.film_stopped(e)` | `user`, `item`, `device` |
| `film.finished` | `on.film_finished(e)` | `user`, `item` |
| `library.changed` | `on.library_changed(e)` | `new`, a list of at most 100 items |
| `user.signed_in` | `on.user_signed_in(e)` | `user`, `device` |
| `user.added` | `on.user_added(e)` | `user` |
| `server.started` | `on.server_started(e)` | |

Each also has `event`, its name, and `at`, the time in seconds since 1970. The three about films are for episodes and
songs too, and need `read = ["watched"]` under `[needs]`.

`user` has `id` and `name`. An item has `id`, `name` and `kind` (such as `Movie` or `Episode`), and where they are
known `year`, `minutes`, `genres`, and for an episode `show`, `season` and `number`.

### What it can do

| Function | What it does | Under `[needs]` |
|---|---|---|
| `log(text)` | writes to Peebee's log | |
| `settings.NAME` | what was chosen for `[setting.NAME]`, or its default | |
| `web.get(url, headers)` | asks a website. The answer has `status` and `body` | `web = ["its name"]` |
| `web.post(url, body, headers)` | the same, sending a text, or a table as JSON | `web = ["its name"]` |
| `json.encode(value)`, `json.decode(text)` | writes and reads JSON | |
| `library.item(id)` | one item, or `nil` | `read = ["library"]` |
| `library.find(text)` | up to 50 items with that in their names | `read = ["library"]` |
| `library.latest(n)` | the newest films, episodes and songs, up to 50 | `read = ["library"]` |

What goes wrong is an error, which `pcall` catches. A setting with `secret = true` is never shown again once it is set.

### Limits

Each event starts the program anew, so variables aren't kept from one to the next. One event may take about a third
of a second of work, 16 MB of memory, 50 lines of log, 100 questions to the library and
10 requests to websites. JSON may have up to 1 MB. A website has 10 seconds to answer, with at
most 1 MB, and a redirect isn't followed. Plugins take turns, so a slow one keeps the others waiting, but never
anybody who watches.
