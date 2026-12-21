/**
 * What every report out of the journal says above its figures, until a tax
 * adviser has looked them over (Feature-Gliederung 4.8, #323): the VAT return,
 * the EÜR and what comes after them. Null once that is done, in one place for
 * all of them.
 */
export const reportPreview: { readonly label: string; readonly note: string } | null = {
  label: 'Vorschau, nicht abgabefertig',
  note: 'Eine Steuerberatung hat diese Auswertung noch nicht geprüft. Bitte jeden Betrag mit der bisherigen Buchhaltung vergleichen, bevor er an das Finanzamt geht.',
}
