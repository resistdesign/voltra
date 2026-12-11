import type { CandidateExecutionContext } from "./Types";

/** Passive accounting shared by the sources and verification in one request. */
export class QueryExecutionContext implements CandidateExecutionContext {
  backendPagesRead = 0;
  candidatesExamined = 0;

  read(count = 1): void {
    this.backendPagesRead += count;
  }

  examine(count: number): void {
    this.candidatesExamined += count;
  }
}
