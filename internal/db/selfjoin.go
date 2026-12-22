package db

import (
	"regexp"
	"strings"
)

// statementAt returns the text of the i-th of n statements, or all of it where a semicolon inside a
// string or function body makes the count come out different.
func statementAt(sql string, i, n int) string {
	var parts []string
	for _, p := range strings.Split(sql, ";") {
		if strings.TrimSpace(p) != "" {
			parts = append(parts, p)
		}
	}
	if len(parts) == n {
		return parts[i]
	}
	return sql
}

// readsTableTwice tells whether a statement has a table more than once in its FROM. The columns that
// Postgres returns name the table but not its alias, so in a self-join a value and the key next to it
// may belong to different rows. It reads text, not a parse tree, so it can only err to true for odd
// input; the result is then read-only.
func readsTableTwice(sql, table string) bool {
	sql = beforeTopWhere(sql)
	re := regexp.MustCompile(`(?i)(?:\bfrom|\bjoin|,)[\s(]*(?:only\s+)?(?:"[^"]+"|[\pL_][\pL\pN_$]*)?\s*\.?\s*"?` + regexp.QuoteMeta(table) + `\b"?`)
	count := 0
	for _, at := range re.FindAllStringIndex(sql, -1) {
		// "a, orders.id" is a column in the select list.
		if !strings.HasPrefix(strings.TrimLeft(sql[at[1]:], " \t\r\n"), ".") {
			count++
		}
	}
	return count > 1
}

// beforeTopWhere cuts a statement at its own WHERE: subqueries there give no columns.
func beforeTopWhere(sql string) string {
	depth := 0
	for i := 0; i < len(sql); i++ {
		switch sql[i] {
		case '(':
			depth++
		case ')':
			depth--
		case 'w', 'W':
			if depth == 0 && i > 0 && strings.ContainsRune(" \t\r\n)", rune(sql[i-1])) &&
				len(sql) > i+5 && strings.EqualFold(sql[i:i+5], "where") && strings.ContainsRune(" \t\r\n(", rune(sql[i+5])) {
				return sql[:i]
			}
		}
	}
	return sql
}
