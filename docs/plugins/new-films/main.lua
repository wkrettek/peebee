-- Posts to a Discord channel when something new is in the library.

function on.library_changed(e)
  if settings.webhook == "" then
    log("it has no webhook yet, so it tells nobody")
    return
  end

  local lines = {}
  for i, item in ipairs(e.new) do
    -- Shows and seasons come with their episodes, and a library or a folder is no news.
    if item.kind == "Movie" or item.kind == "Episode" or item.kind == "Audio" then
      lines[#lines + 1] = item.show and (item.show .. ": " .. item.name) or item.name
    end
  end
  if #lines == 0 then return end

  local title = #lines == 1 and "New in the library" or (#lines .. " new in the library")
  if #lines > 20 then
    lines[21] = "and more"
    lines = { unpack(lines, 1, 21) }
  end

  local answer = web.post(settings.webhook, { embeds = { { title = title, description = table.concat(lines, "\n") } } })
  if answer.status >= 300 then error("Discord said " .. answer.status) end
end
