import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod/v4';
import { createWorkflow, createEventedWorkflow, cloneWorkflow } from './create';
import { cloneWorkflow as cloneEventedWorkflow } from './evented/workflow';
import { createStep, Workflow } from './workflow';

/**
 * Tests for the workflow factory module (create.ts).
 *
 * This module was extracted from workflow.ts to break an ESM init-time cycle.
 * `createWorkflow` returns the base `Workflow` class unless the workflow declares
 * `schedule` while `MASTRA_WORKERS` is set, in which case it uses the evented engine.
 */

const noop = createStep({
  id: 'noop',
  inputSchema: z.object({ v: z.number() }),
  outputSchema: z.object({ v: z.number() }),
  execute: async ({ inputData }) => inputData,
});

describe('createWorkflow', () => {
  it('returns a base Workflow when no schedule is provided', () => {
    const wf = createWorkflow({
      id: 'basic-wf',
      inputSchema: z.object({ v: z.number() }),
      outputSchema: z.object({ v: z.number() }),
    });

    expect(wf).toBeInstanceOf(Workflow);
    expect(wf.id).toBe('basic-wf');
    expect(wf.engineType).toBe('default');
  });

  it('keeps the default engine when schedule is provided and MASTRA_WORKERS is unset', () => {
    vi.stubEnv('MASTRA_WORKERS', '');
    try {
      const wf = createWorkflow({
        id: 'scheduled-wf',
        inputSchema: z.object({ v: z.number() }),
        outputSchema: z.object({ v: z.number() }),
        schedule: { cron: '0 * * * *' },
      });

      expect(wf.id).toBe('scheduled-wf');
      expect(wf.engineType).toBe('default');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('returns an evented Workflow when schedule is provided and MASTRA_WORKERS is set', () => {
    vi.stubEnv('MASTRA_WORKERS', 'scheduler');
    try {
      const wf = createWorkflow({
        id: 'scheduled-split-wf',
        inputSchema: z.object({ v: z.number() }),
        outputSchema: z.object({ v: z.number() }),
        schedule: { cron: '0 * * * *' },
      });

      expect(wf.engineType).toBe('evented');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('allows chaining .then() and .commit()', () => {
    const wf = createWorkflow({
      id: 'chainable-wf',
      inputSchema: z.object({ v: z.number() }),
      outputSchema: z.object({ v: z.number() }),
    })
      .then(noop)
      .commit();

    expect(wf.committed).toBe(true);
  });
});

describe('createEventedWorkflow', () => {
  it('always returns an evented Workflow even without schedule', () => {
    const wf = createEventedWorkflow({
      id: 'forced-evented',
      inputSchema: z.object({ v: z.number() }),
      outputSchema: z.object({ v: z.number() }),
    });

    expect(wf.id).toBe('forced-evented');
    expect(wf.engineType).toBe('evented');
  });
});

describe('cloneWorkflow', () => {
  it('creates a clone with a new id but same structure', () => {
    const original = createWorkflow({
      id: 'original-wf',
      inputSchema: z.object({ v: z.number() }),
      outputSchema: z.object({ v: z.number() }),
    })
      .then(noop)
      .commit();

    const clone = cloneWorkflow(original, { id: 'cloned-wf' });

    expect(clone.id).toBe('cloned-wf');
    expect(clone.committed).toBe(true);
    // Clone should have the same step definitions
    expect(clone.stepDefs).toEqual(original.stepDefs);
  });

  it('clone is independent from the original', () => {
    const original = createWorkflow({
      id: 'orig',
      inputSchema: z.object({ v: z.number() }),
      outputSchema: z.object({ v: z.number() }),
    })
      .then(noop)
      .commit();

    const clone = cloneWorkflow(original, { id: 'copy' });

    expect(clone.id).not.toBe(original.id);
    expect(clone).not.toBe(original);
  });

  it('preserves serializedStepGraph, registered steps, and metadata for sequential workflows', () => {
    const schema = z.object({ value: z.number() });
    const step = (id: string) =>
      createStep({
        id,
        inputSchema: schema,
        outputSchema: schema,
        execute: async ({ inputData }) => inputData,
      });

    const original = createWorkflow({
      id: 'original',
      description: 'Sequential workflow',
      metadata: { owner: 'workflows' },
      inputSchema: schema,
      outputSchema: schema,
    })
      .then(step('first'))
      .then(step('second'))
      .commit();

    const clone = cloneWorkflow(original, { id: 'copy' });

    expect(clone.description).toBe('Sequential workflow');
    expect(clone.metadata).toEqual({ owner: 'workflows' });
    expect(clone.serializedStepGraph).toEqual(original.serializedStepGraph);
    expect(clone.serializedStepGraph).toMatchObject([
      { type: 'step', step: { id: 'first' } },
      { type: 'step', step: { id: 'second' } },
    ]);
    expect(Object.keys(clone.steps)).toEqual(['first', 'second']);
    expect(clone.stepGraph).not.toBe(original.stepGraph);
    expect(clone.serializedStepGraph).not.toBe(original.serializedStepGraph);
    expect(clone.steps).not.toBe(original.steps);
  });

  it('preserves nested workflow serializedStepGraph and steps across execution', async () => {
    const schema = z.object({ value: z.number() });
    const inc = createStep({
      id: 'inc',
      inputSchema: schema,
      outputSchema: schema,
      execute: async ({ inputData }) => ({ value: inputData.value + 1 }),
    });
    const twice = createStep({
      id: 'twice',
      inputSchema: schema,
      outputSchema: schema,
      execute: async ({ inputData }) => ({ value: inputData.value * 2 }),
    });
    const addTen = createStep({
      id: 'third',
      inputSchema: schema,
      outputSchema: schema,
      execute: async ({ inputData }) => ({ value: inputData.value + 10 }),
    });

    const child = createWorkflow({
      id: 'child',
      inputSchema: schema,
      outputSchema: schema,
    })
      .then(inc)
      .then(twice)
      .commit();

    const parent = createWorkflow({
      id: 'parent',
      inputSchema: schema,
      outputSchema: schema,
    })
      .then(child)
      .then(addTen)
      .commit();

    const clonedParent = cloneWorkflow(parent, { id: 'cloned-parent' });

    expect(Object.keys(clonedParent.steps)).toEqual(['child', 'third']);
    expect(clonedParent.serializedStepGraph).toMatchObject([
      {
        type: 'workflow',
        id: 'child',
        workflowId: 'child',
        serializedStepFlow: [
          { type: 'step', step: { id: 'inc' } },
          { type: 'step', step: { id: 'twice' } },
        ],
      },
      { type: 'step', step: { id: 'third' } },
    ]);

    const run = await clonedParent.createRun();
    expect(run.serializedStepGraph).toEqual(clonedParent.serializedStepGraph);
    const result = await run.start({ inputData: { value: 3 } });
    expect(result.status).toBe('success');
    if (result.status === 'success') {
      expect(result.result).toEqual({ value: 18 });
    }
  });

  it('rebuilds serializedStepGraph and steps when setStepFlow is called with one argument', () => {
    const schema = z.object({ value: z.number() });
    const first = createStep({
      id: 'first',
      inputSchema: schema,
      outputSchema: schema,
      execute: async ({ inputData }) => inputData,
    });
    const second = createStep({
      id: 'second',
      inputSchema: schema,
      outputSchema: schema,
      execute: async ({ inputData }) => inputData,
    });

    const original = createWorkflow({
      id: 'original',
      inputSchema: schema,
      outputSchema: schema,
    })
      .then(first)
      .then(second)
      .commit();

    const rebuilt = new Workflow({
      id: 'rebuilt',
      inputSchema: schema,
      outputSchema: schema,
    });
    rebuilt.setStepFlow(original.stepGraph);
    rebuilt.commit();

    expect(Object.keys(rebuilt.steps)).toEqual(['first', 'second']);
    expect(rebuilt.serializedStepGraph).toEqual(original.serializedStepGraph);
  });

  it('preserves serializedStepGraph and steps in evented cloneWorkflow', () => {
    const original = createWorkflow({
      id: 'evented-orig',
      inputSchema: z.object({ v: z.number() }),
      outputSchema: z.object({ v: z.number() }),
    })
      .then(noop)
      .commit();

    const clone = cloneEventedWorkflow(original as any, { id: 'evented-copy' });

    expect(clone.id).toBe('evented-copy');
    expect(clone.serializedStepGraph).toEqual(original.serializedStepGraph);
    expect(Object.keys(clone.steps)).toEqual(['noop']);
  });
});
