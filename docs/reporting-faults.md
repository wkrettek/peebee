# When something goes wrong

Choose **Give feedback** in Settings or in the player, or press **F8**. On a phone the button may say
**Feedback**. The form asks “What happened, or what would you like?” A sentence is enough.
Leave it blank and the ticket is titled “Feedback”.

## What is sent

What you write, and which version you have. Nothing else, unless you tick **Add anonymous technical details**. Then what
helps to find the fault goes along: the system, ffmpeg, how the film is stored, and what the server complained about. It
is gathered in that moment, not before. It names no films, files, folders, people or devices. **Show what is sent** shows
all of it first.

It becomes a ticket at [github.com/wkrettek/peebee](https://github.com/wkrettek/peebee/issues). **Everybody can read it.**

## When the server is Jellyfin

**Show what is sent** builds the preview on your device.
The optional details come only from the app. Jellyfin receives no report and needs no GitHub token.

**Send** opens a draft on GitHub. If your browser blocks it, choose **Open GitHub**. For a long report,
paste the copied text into the draft and review it there. If copying fails, your words stay in the form.
Allow copying or shorten the text and choose **Send** again. Your report becomes public when you submit it on GitHub.

## Letting your Peebee server send it

Without this, a browser opens with the ticket filled in, and whoever sends it needs an account at GitHub. With a token,
your server sends the reports of everybody at home.

1. The owner of the repository opens [a new token](https://github.com/settings/personal-access-tokens/new) at GitHub.
2. **Repository access:** *Only select repositories*, and there `peebee`.
3. **Permissions, Repository permissions:** *Issues*, *Read and write*. Leave everything else.
4. Whoever is the administrator gives it to Peebee.

Such a token can write tickets, only there. Peebee keeps it where only its own user can read it, sends it to GitHub and
nowhere else, and never shows it again. It isn't in the backups. The server needs `curl` for this.

Give a token of its own to each server. If one gets lost, take it back at GitHub, and the others go on.

## Without the app

On the server, `sudo /opt/peebee/peebee --report` prints the same technical details. Nothing is sent. Copy it into
[a new ticket](https://github.com/wkrettek/peebee/issues/new).
