import type { PluginContext } from '@owox/plugin-sdk';

/** The SDK owns the API client; its type is reached through the context, as the guide asks. */
export type OWOXApiClient = PluginContext['owox'];
