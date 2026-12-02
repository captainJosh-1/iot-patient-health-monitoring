import { useState, useEffect } from 'react';
import { PatientProfile } from '@/types/patient';
import {
  subscribeToPatient,
  DEFAULT_PATIENT_ID,
  DEFAULT_DEVICE_ID,
} from '@/services/firebaseService';

export const DEFAULT_FALLBACK_PATIENT: PatientProfile = {
  patientId: DEFAULT_PATIENT_ID,
  fullName: 'Loading Patient...',
  name: 'Loading Patient...',
  age: 0,
  gender: 'Other',
  admissionDate: '—',
  roomBed: 'Telemetry Suite',
  assignedDeviceId: DEFAULT_DEVICE_ID,
  assignedDoctor: 'Attending Physician',
};

export function usePatient(patientId: string = DEFAULT_PATIENT_ID) {
  const [rawPatient, setRawPatient] = useState<PatientProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    setLoading(true);
    const unsubscribe = subscribeToPatient(
      patientId,
      (data) => {
        if (data) {
          const resolvedName = data.name ?? data.fullName;
          setRawPatient({
            ...data,
            fullName: resolvedName || DEFAULT_FALLBACK_PATIENT.fullName,
            name: resolvedName || DEFAULT_FALLBACK_PATIENT.fullName,
          });
        } else {
          setRawPatient(null);
        }
        setLoading(false);
      },
      (err) => {
        console.error('[usePatient] Error subscribing to patient:', err);
        setError(err);
        setLoading(false);
      }
    );

    return () => unsubscribe();
  }, [patientId]);

  const patient = rawPatient || DEFAULT_FALLBACK_PATIENT;

  return { patient, rawPatient, loading, error };
}
