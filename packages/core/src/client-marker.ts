/**
 * Session metadata carried by sessions created by this client (`metadata.client`), distinguishing user-started
 * sessions from automated or probe sessions.
 */
export const CLIENT_MARKER = "occ"

export const CLIENT_METADATA = { client: CLIENT_MARKER } as const
