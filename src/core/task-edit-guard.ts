import type { EditReservationConflict, EditReservationRef } from "./edit-reservations.js";

export interface EditReservationCitation {
  repo_id:string; reservation_id:number; accepted_version:number; paths:string[]; bound_by:string; bound_at:number;
}
export interface TaskEditGuard {
  binding:EditReservationCitation|null;
  status:"active"|"expired"|"released"|"stale"|"conflicted"|"override";
  as_of:number; expires_at:number|null; conflicts:EditReservationConflict[]; conflicts_truncated:boolean; advisory:true;
}
// Called only after execution authority checks, inside the adapter's write transaction.
export type AttemptEditGuard = (input:{
  action:"start"|"renew"; task_id:number; agent:string; attempt_id?:number; edit_reservation?:EditReservationRef;
},at:number) => {citation:EditReservationCitation;expires_at:number;epoch:number}|undefined;
