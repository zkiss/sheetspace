export class WorkbookMutationBarrier {
  private owner: object | undefined;

  get held() { return this.owner !== undefined; }

  async run<T>(options: {
    hasUnsettled: () => boolean;
    hasFailedSaves?: () => boolean;
    execute: () => Promise<T>;
  }): Promise<T> {
    if (this.owner) throw new Error('A workbook transition is already pending.');
    const owner = {};
    this.owner = owner;
    try {
      if (options.hasUnsettled()) throw new Error('Resolve pending sheet and axis creation or workbook transitions before continuing.');
      if (options.hasFailedSaves?.()) throw new Error('Resolve failed saves before continuing.');
      return await options.execute();
    } finally {
      if (this.owner === owner) this.owner = undefined;
    }
  }
}
