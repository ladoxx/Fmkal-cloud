import * as LocalAuthentication from 'expo-local-authentication';

export interface BiometricAvailability {
  available: boolean;
  hasHardware: boolean;
  isEnrolled: boolean;
  supportedTypes: LocalAuthentication.AuthenticationType[];
}

export interface BiometricAuthResult {
  success: boolean;
  unavailable?: boolean;
  errorCode?: string;
}

export async function checkBiometricAvailability(): Promise<BiometricAvailability> {
  const [hasHardware, isEnrolled, supportedTypes] = await Promise.all([
    LocalAuthentication.hasHardwareAsync(),
    LocalAuthentication.isEnrolledAsync(),
    LocalAuthentication.supportedAuthenticationTypesAsync(),
  ]);

  return {
    available: hasHardware && isEnrolled,
    hasHardware,
    isEnrolled,
    supportedTypes,
  };
}

export async function authenticateBiometric(
  promptMessage: string,
  cancelLabel: string,
): Promise<BiometricAuthResult> {
  const status = await checkBiometricAvailability();
  if (!status.available) {
    return {
      success: false,
      unavailable: true,
    };
  }

  const result = await LocalAuthentication.authenticateAsync({
    promptMessage,
    cancelLabel,
    disableDeviceFallback: false,
  });

  if (result.success) {
    return { success: true };
  }

  return {
    success: false,
    errorCode: result.error,
  };
}
