import { ApiError } from "@harly/api";

import { CandidateStatusError } from "@/features/candidate-status/service";

/** Render a status-service refusal as the API's error envelope; anything else is rethrown. */
export function candidateStatusApiError(error: unknown): never {
  if (!(error instanceof CandidateStatusError)) throw error;
  switch (error.code) {
    case "candidate_not_found":
      throw ApiError.notFound(error.message);
    case "event_key_conflict":
      throw ApiError.conflict(error.message);
    default:
      throw ApiError.unprocessable(error.message, { code: error.code });
  }
}
