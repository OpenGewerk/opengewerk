/**
 * The inspections the states' building law asks for at a site, and the law
 * they come from (#1293): its own entry, like the state law of the
 * foundation (ADR 0018), so that whoever imports the core loads and checks
 * none of it. The hint at the solar duty in a quote for a PV system
 * (#1295) reads the same law and comes with it.
 */
export * from './model/solar-duty.js'
export * from './model/state-duty.js'
export {
  federalStateOfPostalCode,
  inForce,
  shippedStateLaw,
  smokeAlarmReadiness,
  smokeAlarmRooms,
  type SmokeAlarmReadiness,
  type SmokeAlarmRooms,
  type SolarTrigger,
  type StateLawSolar,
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
  stateLawSystemName,
} from '@opengewerk/platform-domain/state-law'
