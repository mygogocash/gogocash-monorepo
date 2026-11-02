import { apiClient } from "@/lib/api";
import type {
  LandingRailsAdminResponse,
  SaveLandingRailsPayload,
  SaveLandingRailsResponse,
} from "@/types/api";

export function fetchLandingRails(
  market: string,
): Promise<LandingRailsAdminResponse> {
  return apiClient.getLandingRails(market);
}

export function saveLandingRails(
  payload: SaveLandingRailsPayload,
  market: string,
): Promise<SaveLandingRailsResponse> {
  return apiClient.saveLandingRails(payload, market);
}
