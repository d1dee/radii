import { DatePickerInput, type DatePickerInputProps } from '@mantine/dates';
import { useState } from 'react';

import {
    getDateRangePresets,
    resolveDateRange,
    type DateRange,
    type DateRangeSelection,
} from '@/lib/dateRange';
import classes from './DateRangePicker.module.css';

export type DateRangePickerProps = Pick<
    DatePickerInputProps<'range'>,
    | 'label'
    | 'disabled'
    | 'w'
    | 'miw'
    | 'size'
    | 'dropdownType'
    | 'id'
    | 'aria-label'
    | 'clearButtonProps'
> & {
    timezone: string;
    description?: boolean;
} & (
    | {
          clearable: true;
          value: DateRangeSelection | null;
          onChange: (value: DateRangeSelection | null) => void;
      }
    | {
          clearable?: false;
          value: DateRangeSelection;
          onChange: (value: DateRangeSelection) => void;
      }
);

export function DateRangePicker({
    timezone,
    value,
    onChange,
    clearable,
    label = 'Date range',
    description = false,
    ...props
}: DateRangePickerProps) {
    const presets = getDateRangePresets(timezone);
    const selectedPreset = value && 'preset' in value
        ? presets.find((item) => item.id === value.preset)
        : undefined;
    const dates: [string | null, string | null] = value
        ? resolveDateRange(value, timezone).dates
        : [null, null];
    const [draftRange, setDraftRange] = useState<[
        string | null,
        string | null,
    ] | null>(null);

    const applyRange = (next: [string | null, string | null]) => {
        setDraftRange(next);
        if (!next[0] && !next[1]) {
            if (clearable) onChange(null);
            setDraftRange(null);
            return;
        }
        if (!next[0] || !next[1]) return;
        const range: DateRange = [next[0], next[1]];
        // Mantine passes the selected preset tuple unchanged. Date equality
        // cannot distinguish overlapping presets, such as Sundays' week ranges.
        const preset = presets.find((item) => item.value === next);
        onChange(preset ? { preset: preset.id } : { range });
        setDraftRange(null);
    };

    return (
        <DatePickerInput
            {...props}
            type='range'
            label={label}
            description={
                description ? `${timezone} - weeks start on Monday` : undefined
            }
            placeholder={clearable ? 'All dates' : 'Select date range'}
            clearable={clearable}
            value={draftRange ?? dates}
            onChange={applyRange}
            onDropdownClose={() => setDraftRange(null)}
            presets={presets}
            classNames={{
                input: classes.input,
                datePickerRoot: classes.datePickerRoot,
                presetsList: classes.presetsList,
            }}
            valueFormat='DD MMM YYYY'
            valueFormatter={
                !draftRange && selectedPreset
                    ? () => selectedPreset.label
                    : undefined
            }
            firstDayOfWeek={1}
            allowSingleDateInRange
            maxDate={presets[0].value[1]}
        />
    );
}
