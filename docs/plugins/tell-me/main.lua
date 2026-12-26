-- Tells your phone when somebody has watched a film to its end, by way of ntfy.sh.

function on.film_finished(e)
  if settings.topic == "" then
    log("it has no topic yet, so it tells nobody")
    return
  end

  local film = e.item.show and (e.item.show .. ": " .. e.item.name) or e.item.name

  local headers = { Title = "Peebee" }
  if settings.token ~= "" then headers.Authorization = "Bearer " .. settings.token end

  local answer = web.post("https://ntfy.sh/" .. settings.topic, e.user.name .. " has watched " .. film, headers)
  if answer.status == 200 then
    log("told " .. settings.topic .. " about " .. film)
  else
    error("ntfy.sh said " .. answer.status)
  end
end
