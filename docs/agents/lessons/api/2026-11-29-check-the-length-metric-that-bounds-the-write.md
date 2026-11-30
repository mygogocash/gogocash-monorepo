# Check the length metric that bounds the write

- Lesson: Before copying a Mongoose length bound into a `char_length` CHECK, trace the service write and compare a boundary value containing a variation selector against both checks.
- Why: `@MaxLength(500)` accepted a value that reached 501 PostgreSQL characters. The #7264 write stayed within the SQL bound because the service also checked its UTF-16 length.
- Source: #7215, #7264
