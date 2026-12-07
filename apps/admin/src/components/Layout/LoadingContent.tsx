export function ResourceLoader({ label }: { label: string }) {
    return (
        <div className='resource-loader-stage' role='status'>
            <div className='resource-loader' aria-hidden='true' />
            <span className='resource-loader-label'>{label}</span>
        </div>
    );
}

export function LoadingContent({
    fullPage = false,
    label = 'Loading admin console...',
    height,
}: {
    fullPage?: boolean;
    label?: string;
    height?: number;
}) {
    return (
        <div
            className={`admin-loading${fullPage ? ' admin-loading-full' : ''}`}
            style={height === undefined ? undefined : { minHeight: height }}
        >
            <ResourceLoader label={label} />
        </div>
    );
}
