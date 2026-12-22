/**
 * Starts the browser downloading `url`, saved as the server names it, or
 * answers false if it's no longer there. Asked first, as a link to a missing
 * file would download the error. The browser fetches it, not the page, so a
 * large file is never held in memory. Throws if the server can't be reached
 * or refuses.
 */
export async function downloadFile(url: string, name: string) {
  const response = await fetch(url, { method: 'HEAD' })
  if (response.status === 404) {
    return false
  }
  if (!response.ok) {
    throw new Error(`Download failed: ${response.status}`)
  }
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  return true
}
