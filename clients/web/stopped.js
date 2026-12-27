// Only a tab leaving a film sends a message, and only to stop it at this server.
onconnect = ({ ports: [port] }) => {
  port.onmessage = async ({ data: { id, options } }) => {
    const status = await fetch('/Sessions/Playing/Stopped', options).then(r => r.status, () => 0)
    port.postMessage({ id, status, body: '' })
  }
  port.postMessage('ready')
}
