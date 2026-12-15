import React, { useMemo, useState } from 'react';
import type { DentalChartRow, Locale, ToothCondition } from '../../shared/types.ts';

const UPPER_RIGHT = [18, 17, 16, 15, 14, 13, 12, 11];
const UPPER_LEFT = [21, 22, 23, 24, 25, 26, 27, 28];
const LOWER_RIGHT = [48, 47, 46, 45, 44, 43, 42, 41];
const LOWER_LEFT = [31, 32, 33, 34, 35, 36, 37, 38];

export const TOOTH_CONDITIONS: Array<{
  value: ToothCondition;
  ar: string;
  en: string;
  colorClass: string;
}> = [
  {
    value: 'healthy',
    ar: 'سليم',
    en: 'Healthy',
    colorClass: 'border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0f172a] text-slate-700 dark:text-slate-200',
  },
  {
    value: 'caries',
    ar: 'تسوس',
    en: 'Caries',
    colorClass: 'border-rose-500/70 bg-rose-500/15 text-rose-700 dark:text-rose-300',
  },
  {
    value: 'filled',
    ar: 'حشوة',
    en: 'Filled',
    colorClass: 'border-sky-500/70 bg-sky-500/15 text-sky-700 dark:text-sky-300',
  },
  {
    value: 'crown',
    ar: 'تاج / تلبيسة',
    en: 'Crown',
    colorClass: 'border-amber-500/70 bg-amber-500/15 text-amber-700 dark:text-amber-300',
  },
  {
    value: 'root_canal',
    ar: 'علاج عصب',
    en: 'Root Canal',
    colorClass: 'border-purple-500/70 bg-purple-500/15 text-purple-700 dark:text-purple-300',
  },
  {
    value: 'extraction_needed',
    ar: 'يحتاج خلع',
    en: 'Extraction Needed',
    colorClass: 'border-red-600/80 bg-red-600/20 text-red-700 dark:text-red-300',
  },
  {
    value: 'missing',
    ar: 'مفقود',
    en: 'Missing',
    colorClass: 'border-slate-400/50 bg-slate-200/60 dark:bg-slate-800/80 text-slate-400 line-through',
  },
  {
    value: 'implant',
    ar: 'زراعة',
    en: 'Implant',
    colorClass: 'border-teal-500/70 bg-teal-500/15 text-teal-700 dark:text-teal-300',
  },
  {
    value: 'bridge',
    ar: 'جسر',
    en: 'Bridge',
    colorClass: 'border-indigo-500/70 bg-indigo-500/15 text-indigo-700 dark:text-indigo-300',
  },
];

interface DentalChartProps {
  teeth: DentalChartRow[];
  locale: Locale;
  editable: boolean;
  onSaveTooth?: (payload: {
    toothNumber: number;
    condition: ToothCondition;
    surface?: string;
    needsTreatment: boolean;
    notes: string;
  }) => Promise<void>;
}

export const DentalChart: React.FC<DentalChartProps> = ({
  teeth,
  locale,
  editable,
  onSaveTooth,
}) => {
  const teethMap = useMemo(() => {
    const map = new Map<number, DentalChartRow>();
    for (const row of teeth) {
      map.set(row.tooth_number, row);
    }
    return map;
  }, [teeth]);

  const [selectedTooth, setSelectedTooth] = useState<number>(11);
  const current = teethMap.get(selectedTooth);

  const [condition, setCondition] = useState<ToothCondition>(current?.condition ?? 'healthy');
  const [surface, setSurface] = useState<string>(current?.surface ?? '');
  const [needsTreatment, setNeedsTreatment] = useState<boolean>(Boolean(current?.needs_treatment));
  const [notes, setNotes] = useState<string>(current?.notes ?? '');
  const [saving, setSaving] = useState(false);

  const selectTooth = (num: number) => {
    setSelectedTooth(num);
    const existing = teethMap.get(num);
    setCondition(existing?.condition ?? 'healthy');
    setSurface(existing?.surface ?? '');
    setNeedsTreatment(Boolean(existing?.needs_treatment));
    setNotes(existing?.notes ?? '');
  };

  const getStyle = (num: number) => {
    const row = teethMap.get(num);
    const found = TOOTH_CONDITIONS.find((c) => c.value === (row?.condition ?? 'healthy'));
    return found?.colorClass ?? TOOTH_CONDITIONS[0]!.colorClass;
  };

  const renderRow = (numbers: number[], label: string) => (
    <div className="space-y-1.5">
      <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{label}</div>
      <div className="grid grid-cols-8 gap-1.5" dir="ltr">
        {numbers.map((num) => {
          const row = teethMap.get(num);
          const isSelected = selectedTooth === num;
          return (
            <button
              key={num}
              type="button"
              onClick={() => selectTooth(num)}
              className={`relative flex flex-col items-center justify-center rounded-lg border px-1 py-2 text-xs font-semibold tabular-nums transition-all cursor-pointer ${getStyle(num)} ${
                isSelected ? 'ring-2 ring-teal-500 ring-offset-1 dark:ring-offset-[#111a2e]' : 'hover:border-teal-400'
              }`}
              title={`${locale === 'ar' ? 'السن' : 'Tooth'} ${num}`}
            >
              <span>{num}</span>
              {row?.needs_treatment ? (
                <span className="mt-0.5 h-1.5 w-1.5 rounded-full bg-amber-500" />
              ) : (
                <span className="mt-0.5 h-1.5 w-1.5 rounded-full bg-transparent" />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editable || !onSaveTooth) return;
    setSaving(true);
    try {
      await onSaveTooth({
        toothNumber: selectedTooth,
        condition,
        surface: surface.trim() || undefined,
        needsTreatment,
        notes: notes.trim(),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Legend */}
      <div className="flex flex-wrap gap-2 text-[11px]">
        {TOOTH_CONDITIONS.map((item) => (
          <div
            key={item.value}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 ${item.colorClass}`}
          >
            <span>{locale === 'ar' ? item.ar : item.en}</span>
          </div>
        ))}
      </div>

      {/* FDI Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0b1220]/60 p-4">
        {renderRow(UPPER_RIGHT, locale === 'ar' ? 'الفك العلوي — اليمين (18-11)' : 'Upper Right (18–11)')}
        {renderRow(UPPER_LEFT, locale === 'ar' ? 'الفك العلوي — اليسار (21-28)' : 'Upper Left (21–28)')}
        {renderRow(LOWER_RIGHT, locale === 'ar' ? 'الفك السفلي — اليمين (48-41)' : 'Lower Right (48–41)')}
        {renderRow(LOWER_LEFT, locale === 'ar' ? 'الفك السفلي — اليسار (31-38)' : 'Lower Left (31–38)')}
      </div>

      {/* Inspector / Editor */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-4">
        <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3 mb-4">
          <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            {locale === 'ar' ? 'تفاصيل السن رقم' : 'Tooth Inspector'}{' '}
            <span className="font-mono text-teal-600 dark:text-teal-400">#{selectedTooth}</span>
          </div>
          {current?.updated_at && (
            <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              {current.updated_at.slice(0, 10)}
            </span>
          )}
        </div>

        {editable ? (
          <form onSubmit={(e) => void handleSubmit(e)} className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                {locale === 'ar' ? 'الحالة السريرية' : 'Clinical Condition'}
              </label>
              <select
                value={condition}
                onChange={(e) => setCondition(e.target.value as ToothCondition)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
              >
                {TOOTH_CONDITIONS.map((item) => (
                  <option key={item.value} value={item.value}>
                    {locale === 'ar' ? item.ar : item.en}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                {locale === 'ar' ? 'السطح المصاب (اختياري: O / M / D / B / L)' : 'Surface (optional: O / M / D / B / L)'}
              </label>
              <input
                type="text"
                value={surface}
                onChange={(e) => setSurface(e.target.value)}
                placeholder="MOD"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                {locale === 'ar' ? 'ملاحظات الطبيب على السن' : 'Doctor Tooth Notes'}
              </label>
              <textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="md:col-span-2 flex flex-wrap items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={needsTreatment}
                  onChange={(e) => setNeedsTreatment(e.target.checked)}
                  className="rounded border-slate-400 text-teal-600 focus:ring-teal-500"
                />
                <span>{locale === 'ar' ? 'يتطلب متابعة أو تدخل علاجي' : 'Requires treatment follow-up'}</span>
              </label>

              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-teal-600 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-500 disabled:opacity-50 cursor-pointer"
              >
                {saving
                  ? locale === 'ar'
                    ? 'جارٍ الحفظ...'
                    : 'Saving...'
                  : locale === 'ar'
                    ? 'حفظ حالة السن'
                    : 'Save Tooth Status'}
              </button>
            </div>
          </form>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-sm">
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                {locale === 'ar' ? 'الحالة' : 'Condition'}
              </div>
              <div className="mt-1 font-medium text-slate-900 dark:text-slate-100">
                {(() => {
                  const found = TOOTH_CONDITIONS.find((c) => c.value === (current?.condition ?? 'healthy'));
                  return found ? (locale === 'ar' ? found.ar : found.en) : '-';
                })()}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                {locale === 'ar' ? 'السطح' : 'Surface'}
              </div>
              <div className="mt-1 font-mono text-slate-900 dark:text-slate-100">
                {current?.surface || '—'}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                {locale === 'ar' ? 'ملاحظات' : 'Notes'}
              </div>
              <div className="mt-1 text-slate-700 dark:text-slate-300">
                {current?.notes || '—'}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
