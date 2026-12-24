// Compatibility wrapper — canonical pluggable zero-PHI SMS dispatcher lives in clinical/shared/sms/index.mjs.
export {
  SUPPORTED_SMS_PROVIDERS,
  composeDirectLinkSms,
  isGsm7,
  isSelfHostedMode,
  normalizeSmsDestination,
  resetSmsSenderCacheForTests,
  resolveSmsProvider,
  sendDirectLinkSms,
  sendSms,
  smsConfigReason,
  smsConfigured,
  smsFrom,
  smsSelfHostedReady,
  toGsm7Safe,
  validateZeroPhiSmsContent,
} from '../../clinical/shared/sms/index.mjs';
