import { dayjs } from '@/lib/dayjs';

export type DateRange = [string, string];
export type DateRangePreset =
    | 'today'
    | 'this-week'
    | 'this-month'
    | 'past-month'
    | 'past-week';
export type DateRangeSelection =
    | { preset: DateRangePreset }
    | { range: DateRange };

export function getDateRangePresets(timezone: string): {
    id: DateRangePreset;
    label: string;
    value: DateRange;
}[] {
    // Do calendar arithmetic on date-only values, then resolve each boundary
    // in the requested timezone so DST changes do not shift midnight.
    const today = dayjs(dayjs().tz(timezone).format('YYYY-MM-DD'));
    const end = today.format('YYYY-MM-DD');
    const range = (start: string): DateRange => [start, end];
    return [
        { id: 'today', label: 'Today', value: range(end) },
        {
            id: 'this-week',
            label: 'This week',
            value: range(
                today.subtract((today.day() + 6) % 7, 'day').format('YYYY-MM-DD'),
            ),
        },
        {
            id: 'this-month',
            label: 'This month',
            value: range(today.startOf('month').format('YYYY-MM-DD')),
        },
        {
            id: 'past-month',
            label: 'Past month (last 30 days)',
            value: range(today.subtract(29, 'day').format('YYYY-MM-DD')),
        },
        {
            id: 'past-week',
            label: 'Past week (last 7 days)',
            value: range(today.subtract(6, 'day').format('YYYY-MM-DD')),
        },
    ];
}

export function resolveDateRange(
    selection: DateRangeSelection,
    timezone: string,
) {
    const dates =
        'range' in selection
            ? selection.range
            : getDateRangePresets(timezone).find(
                  (item) => item.id === selection.preset,
              )!.value;
    return {
        dates,
        from: dayjs.tz(dates[0], timezone).startOf('day').toDate(),
        to: dayjs.tz(dates[1], timezone).endOf('day').toDate(),
    };
}
