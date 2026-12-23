# pkg/time refuses the Africa/Casablanca TZif file

Blood 0.0.19, tzdata 2026a. The file's footer is `<+00>0<+01>,0/0,J365/25` (daylight saving all year), and
`time.TimeZone.parse` fails with `InvalidFooter` at byte 2428. Other TZif readers accept the file.

```blood
test "Casablanca parses" {
    provide { std.sys.Host } {
        let bytes = std.sys.Fs.read("/usr/share/zoneinfo/Africa/Casablanca")?
        let parsed = try time.TimeZone.parse(bytes.view_of())
        assert parsed.is_ok()
    }
}
```

Workaround: `parse_tzif` in `pkg/scheduled/zone.blood` drops the footer and parses again.
