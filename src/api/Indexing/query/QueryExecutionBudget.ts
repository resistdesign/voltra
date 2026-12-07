import {
  IndexQueryError,
  IndexQueryErrorCode,
  type CandidateExecutionBudget,
  type IndexSearchLimits,
} from "./Types";

/** One accounting scope for planning, probes, streams, membership and canonical reads. */
export class QueryExecutionBudget implements CandidateExecutionBudget {
  backendPagesRead = 0;
  candidatesExamined = 0;
  constructor(readonly limits: IndexSearchLimits) {}
  /** Charge logical source/lookup operations in the shared request scope. */
  read(count = 1): void {
    this.backendPagesRead += count;
    if (this.backendPagesRead > this.limits.maxBackendPages) this.fail("read");
  }
  /** Charge candidates actually traversed, including rejected and probe rows. */
  examine(count: number): void {
    this.candidatesExamined += count;
    if (this.candidatesExamined > this.limits.maxCandidates)
      this.fail("candidate");
  }
  private fail(kind: string): never {
    throw new IndexQueryError(
      IndexQueryErrorCode.BUDGET_EXCEEDED,
      `Query exceeded its total request ${kind} budget; narrow criteria or raise the explicit limit.`,
    );
  }
}
