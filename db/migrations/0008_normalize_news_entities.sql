UPDATE news_item
SET summary = btrim(regexp_replace(replace(replace(summary,'&amp;nbsp;',' '),'&nbsp;',' '), E'\\s+', ' ', 'g'))
WHERE summary LIKE '%&nbsp;%' OR summary LIKE '%&amp;nbsp;%';
