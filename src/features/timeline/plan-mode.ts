import { Platform } from 'react-native';

// No PC (web) o "Hoje" é montado à mão na aba Escolher: o plano nasce vazio e não é
// reabastecido sozinho. No Android segue a montagem automática.
export function isManualPlanMode(): boolean {
  return Platform.OS === 'web';
}

// Saldo de vídeo do PC: 60 min em dia útil, 90 min no fim de semana.
export function getPcDailyTargetMinutes(date = new Date()): number {
  const day = date.getDay();
  return day === 0 || day === 6 ? 90 : 60;
}
