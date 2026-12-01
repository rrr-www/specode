import { templateText } from '../templates-data.js';

// Loaded lazily: `specode check` (and every other command) must start even
// when the templates directory is absent — only `init` needs these files.
export const workflowYml = (): string => templateText('specode.yml');
export const botResolveYml = (): string => templateText('bot-resolve.yml');
export const mergeQueueYml = (): string => templateText('merge-queue.yml');
export const tier0AutomergeYml = (): string => templateText('tier0-automerge.yml');
