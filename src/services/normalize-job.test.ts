import { describe, expect, it } from 'vitest';
import { normalizeJob } from './content';
import type { Job } from '@/lib/mavera/sm-shared';

const job = (extra: Record<string, unknown>) => ({ job_id: 'job_1', client_id: 'bloom', status: 'done', created_at: '2026-12-04T12:00:00Z', ...extra }) as unknown as Job;

describe('campaigns from your own upload', () => {
  it('get a brief, so pages that show it never break', () => {
    expect(normalizeJob(job({ prompt: null, title: ' Mavera logo ' }))!.prompt).toBe('Mavera logo');
    expect(normalizeJob(job({ prompt: null }))!.prompt).toBe('Your upload');
    expect(normalizeJob(job({ prompt: '  ' }))!.prompt).toBe('Your upload');
  });
  it('leave AI campaigns as they are', () => {
    const j = job({ prompt: 'Launch our autumn menu' });
    expect(normalizeJob(j)).toBe(j);
    expect(normalizeJob(null)).toBeNull();
  });
});
