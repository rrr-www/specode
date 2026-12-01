import { templateText } from '../templates-data.js';

export const maintenanceYml = (): string => templateText('maintenance.yml');
export const remediateYml = (): string => templateText('remediate.yml');
