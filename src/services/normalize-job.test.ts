import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/http';
import type { Job } from '@/lib/mavera/sm-shared';

const { sm } = vi.hoisted(() => ({ sm: vi.fn() }));
vi.mock('@/lib/mavera/sm-api.server', () => ({ smRequest: sm }));
vi.mock('@/lib/mavera/tenant.server', async (orig) => ({ ...(await orig<object>()), accountForClient: vi.fn(async () => ({ id: 'acc-1', client_id: 'bloom' })) }));
const { normalizeJob, listJobs } = await import('./content');

const job = (extra: Record<string, unknown>) => ({ job_id: 'job_1', client_id: 'bloom', status: 'done', created_at: '2026-12-04T12:00:00Z', ...extra }) as unknown as Job;

describe('campaigns from your own upload', () => {
  it('get a name, so pages that show the brief never break', () => {
    expect(normalizeJob(job({ prompt: null }), 'Weekend brunch')!.prompt).toBe('Weekend brunch');
    expect(normalizeJob(job({ prompt: null, title: ' Mavera logo ' }))!.prompt).toBe('Mavera logo');
    expect(normalizeJob(job({ prompt: null }))!.prompt).toBe('Your upload');
    expect(normalizeJob(job({ prompt: '  ' }), '')!.prompt).toBe('Your upload');
  });
  it('leave AI campaigns as they are', () => {
    const j = job({ prompt: 'Launch our autumn menu' });
    expect(normalizeJob(j, 'ignored')).toBe(j);
    expect(normalizeJob(null)).toBeNull();
  });
  it('show the saved name in the list, and look up an older upload once from its post title', async () => {
    const saved = [{ job_id: 'upload_1', name: 'Weekend brunch' }];
    const updateOne = vi.fn(async () => ({}));
    const db = { jobs: { find: vi.fn(() => ({ toArray: async () => saved })), updateOne } };
    sm.mockImplementation(async (path: string) => path.startsWith('sm/jobs')
      ? { jobs: [job({ job_id: 'ai_1', prompt: 'Autumn menu' }), job({ job_id: 'upload_1', prompt: null }), job({ job_id: 'upload_2', prompt: null })] }
      : { job: job({ job_id: 'upload_2', prompt: null }), posts: [{ post_id: 'upload_2_p01', title: 'Latte art video' }] });
    const list = await listJobs({ db, userId: 'u1', user: {} } as unknown as AuthContext, { client_id: 'bloom' });
    expect(list.map((j) => j.prompt)).toEqual(['Autumn menu', 'Weekend brunch', 'Latte art video']);
    expect(sm).toHaveBeenCalledTimes(2);
    expect(updateOne).toHaveBeenCalledWith({ job_id: 'upload_2' }, expect.objectContaining({ $set: { name: 'Latte art video' } }), { upsert: true });
  });
});
