/**
 * The inspections the states' building law asks for at a site, and the law
 * they come from (#1293): its own entry, like the state law of the
 * foundation (ADR 0018), so that whoever imports the core loads and checks
 * none of it.
 */
export * from './model/state-duty.js'
export {
  federalStateOfPostalCode,
  inForce,
  shippedStateLaw,
  smokeAlarmReadiness,
  smokeAlarmRooms,
  type SmokeAlarmReadiness,
  type SmokeAlarmRooms,
  type StateLawBuildingKind,
  stateLawBuildingKindLabels,
  type StateLawInspectedSystem,
  type StateLawInspection,
  type StateLawInspector,
  stateLawInspectorLabels,
  type StateLawInstallationKind,
  stateLawInstallationKindLabels,
  stateLawInstallationKinds,
  stateLawBuildingKinds,
  type StateLawSmokeAlarms,
  stateLawInspectors,
} from '@opengewerk/platform-domain/state-law'
