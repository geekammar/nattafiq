/** Groups module — B00: policy re-exports only. Group commands arrive in B01. */
export {
  isPolicyAllowed,
  validateExecution,
  validateJoin,
  validatePublication,
} from "@/shared/policy";
export type {
  FulfillmentPolicy,
  GroupPolicy,
  Intent,
  PaymentPolicy,
  ProductKind,
  Visibility,
} from "@/shared/policy";
export {
  canTransitionGroup,
  commercialWritesAllowed,
  isGroupTerminal,
} from "@/shared/transitions";
export type { GroupLifecycle, ModerationState } from "@/shared/transitions";
