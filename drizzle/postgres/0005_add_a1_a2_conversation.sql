-- Дополняем активный набор, сохраняя прогресс по ID карточки.
INSERT INTO "chunks" ("id", "ru", "en", "examples", "active")
VALUES
  ('hows-it-going', 'Как дела?', 'How''s it going?', '["Hey, Maya! How''s it going?","How''s it going with your new job?"]'::jsonb, true),
  ('how-do-you-like-it-so-far', 'Как тебе пока?', 'How do you like it so far?', '["You''ve been here a week. How do you like it so far?","You''re halfway through the book. How do you like it so far?"]'::jsonb, true),
  ('have-you-ever', 'Ты когда-нибудь…?', 'Have you ever…?', '["Have you ever been to London?","Have you ever tried sushi?"]'::jsonb, true),
  ('im-just-wondering-if', 'Мне просто интересно, … ли…', 'I''m just wondering if…', '["I''m just wondering if you''re free tomorrow.","I''m just wondering if I can pay by card."]'::jsonb, true),
  ('you-mean', 'Ты имеешь в виду…?', 'You mean…?', '["You mean we have to leave now?","You mean this seat is free?"]'::jsonb, true),
  ('i-got-it', 'Понял!', 'I got it!', '["I got it! I need to restart the app.","Thanks for explaining. I got it!"]'::jsonb, true),
  ('sorry-to-hear-that', 'Жаль это слышать.', 'Sorry to hear that.', '["You missed your flight? Sorry to hear that.","Sorry to hear that you''re feeling sick."]'::jsonb, true),
  ('for-now', 'Пока что', 'for now', '["Let''s leave it here for now.","I''m working from home for now."]'::jsonb, true),
  ('because-of', 'Из-за…', 'because of…', '["We stayed home because of the rain.","The train was late because of the snow."]'::jsonb, true),
  ('even-if', 'Даже если…', 'even if…', '["I''ll go for a walk even if it rains.","Call me even if it gets late."]'::jsonb, true),
  ('eat-out', 'Есть вне дома', 'eat out', '["We eat out on Fridays.","Do you want to eat out tonight?"]'::jsonb, true),
  ('invite-someone-over', 'Пригласить кого-нибудь к себе', 'invite someone over', '["Let''s invite Sam over for dinner.","She invited me over for coffee."]'::jsonb, true),
  ('throw-away', 'Выбросить', 'throw away', '["Should I throw away this box?","Don''t throw it away."]'::jsonb, true),
  ('take-part-in', 'Принять участие в…', 'take part in…', '["Would you like to take part in the competition?","We took part in a school play."]'::jsonb, true),
  ('i-dont-mind', 'Я не против…', 'I don''t mind…', '["I don''t mind waiting.","I don''t mind working in a team."]'::jsonb, true),
  ('id-rather', 'Я бы предпочёл…', 'I''d rather…', '["I''d rather stay at home.","I''d rather pay by card."]'::jsonb, true),
  ('im-used-to', 'Я привык к…', 'I''m used to…', '["I''m used to working remotely.","I''m used to hot weather."]'::jsonb, true),
  ('come-up-with', 'Придумать что-либо', 'come up with', '["Can you come up with a better idea?","She came up with a name for the project."]'::jsonb, true),
  ('at-the-same-time', 'В то же время / одновременно', 'at the same time', '["I was excited and nervous at the same time.","We can''t work on everything at the same time.","I''d like to save money and make the most of my trip at the same time."]'::jsonb, true)
ON CONFLICT ("id") DO UPDATE SET
  "ru" = EXCLUDED."ru",
  "en" = EXCLUDED."en",
  "examples" = EXCLUDED."examples",
  "active" = true;
