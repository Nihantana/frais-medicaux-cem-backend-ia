import { describe, expect, it, vi } from 'vitest';
import { AgentRepository } from '../../src/modules/agent/repositories/agent.repository.js';

describe('AgentRepository.findByNameWithPersonne', () => {
  it('matches all query terms against either name field', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const repository = new AgentRepository(
      { agent: { findMany } } as never,
    );

    await repository.findByNameWithPersonne('  Marie   Jean  ');

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            {
              OR: [
                {
                  personne: {
                    nom: { contains: 'Marie', mode: 'insensitive' },
                  },
                },
                {
                  personne: {
                    prenom: { contains: 'Marie', mode: 'insensitive' },
                  },
                },
              ],
            },
            {
              OR: [
                {
                  personne: {
                    nom: { contains: 'Jean', mode: 'insensitive' },
                  },
                },
                {
                  personne: {
                    prenom: { contains: 'Jean', mode: 'insensitive' },
                  },
                },
              ],
            },
          ],
        },
      }),
    );
  });

  it('does not query for a blank name', async () => {
    const findMany = vi.fn();
    const repository = new AgentRepository(
      { agent: { findMany } } as never,
    );

    await expect(repository.findByNameWithPersonne('   ')).resolves.toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });
});
