'use strict';

const { makeLeaderAwareJob } = require('../src/jobs/leaderAwareJob');

// #813 — two instances must not double-run cron work.
describe('leaderAwareJob.runIfLeader', () => {
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  const makeJob = (isLeader) =>
    makeLeaderAwareJob({
      job: { start: jest.fn(), stop: jest.fn() },
      jobName: 'test_job',
      leaderElection: {
        isLeader: () => isLeader,
        tryAcquire: jest.fn(),
        renew: jest.fn(),
        startRenewLoop: jest.fn(),
        stopRenewLoop: jest.fn(),
        getState: () => ({}),
      },
      logger,
    });

  it('runs the work on the leader', async () => {
    const work = jest.fn().mockResolvedValue('done');
    await expect(makeJob(true).runIfLeader(work)).resolves.toEqual({ ran: true, result: 'done' });
    expect(work).toHaveBeenCalledTimes(1);
  });

  it('skips the work on a non-leader', async () => {
    const work = jest.fn();
    await expect(makeJob(false).runIfLeader(work)).resolves.toEqual({ ran: false });
    expect(work).not.toHaveBeenCalled();
  });
});
