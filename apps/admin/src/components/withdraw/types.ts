// Shared form-state type for the withdraw feature. Lives in its own module so
// both `WithdrawTable` (which owns the state) and its consumers
// (`ModalWithdraw`, `WithdrawDetail`) can import it without creating a circular
// dependency between the table and the modal.
export interface WithdrawRequestForm {
  file: File | null;
  id: string;
  status: string;
  /**
   * Why the request is being refused. Collected only when the status is being
   * set to `rejected`, where the API requires it. Empty for every other status.
   */
  rejection_reason?: string;
}
