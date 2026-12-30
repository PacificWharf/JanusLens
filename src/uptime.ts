/**
 * Format server uptime consistently in the CLI and Settings.
 *
 * @param seconds - Elapsed whole seconds from the status endpoint.
 * @returns The duration with leading zero units omitted.
 */
export const formatUptime = (seconds: number) => {
    const minutes = Math.floor(seconds / 60)
    const hours = Math.floor(minutes / 60)
    const days = Math.floor(hours / 24)
    const parts = []
    if (days >= 365) parts.push(`${Math.floor(days / 365)}y`)
    if (days) parts.push(`${days % 365}d`)
    if (hours) parts.push(`${hours % 24}h`)
    if (minutes) parts.push(`${minutes % 60}m`)
    parts.push(`${seconds % 60}s`)
    return parts.join(' ')
}
