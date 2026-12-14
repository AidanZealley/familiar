// ChatGPT sign-in for a Worker. Its own entry, so a Worker whose models use
// API keys doesn't bundle it.
import { registerBunOAuthFlows } from '@earendil-works/pi-ai/bun-oauth'

/**
 * Bundles the models' sign-in flows, for `openWorkspace`'s `account`. Pi
 * otherwise imports them by a path bundlers can't follow, which a Worker
 * can't load. Call it once, as the module loads. Pi named its entry for
 * Bun's executables, which need the same.
 */
export const registerSignIn = registerBunOAuthFlows
