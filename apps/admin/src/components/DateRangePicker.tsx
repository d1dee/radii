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
    'label' | 'disabled' | 'w' | 'size' | 'dropdownType' | 'id'
> & {
    timezone: string;
    value: DateRangeSelection;
    onChange: (value: DateRangeSelection) => void;
};

export function DateRangePicker({
    timezone,
    value,
    onChange,
    label = 'Date range',
    ...props
}: DateRangePickerProps) {
    const presets = getDateRangePresets(timezone);
    const selectedPreset = 'preset' in value
        ? presets.find((item) => item.id === value.preset)
        : undefined;
    const { dates } = resolveDateRange(value, timezone);
    const [draftRange, setDraftRange] = useState<[
        string | null,
        string | null,
    ] | null>(null);

    const applyRange = (next: [string | null, string | null]) => {
        setDraftRange(next);
        if (!next[0] || !next[1]) return;
        const range: DateRange = [next[0], next[1]];
        const preset = presets.find(
            (item) => item.value[0] === range[0] && item.value[1] === range[1],
        );
        onChange(preset ? { preset: preset.id } : { range });
        setDraftRange(null);
    };

    return (
        <DatePickerInput
            {...props}
            type='range'
            label={label}
            description={`${timezone} - weeks start on Monday`}
            value={draftRange ?? dates}
            onChange={applyRange}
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
