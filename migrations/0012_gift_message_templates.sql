CREATE TABLE IF NOT EXISTS gift_message_templates (
  id                TEXT        PRIMARY KEY,
  occasion_type     TEXT        NOT NULL CHECK (occasion_type IN (
    'anniversary',
    'birthday',
    'christmas',
    'eid',
    'graduation',
    'housewarming',
    'new_baby',
    'thank_you',
    'valentines',
    'wedding'
  )),
  occasion          TEXT        NOT NULL CHECK (char_length(occasion) BETWEEN 1 AND 60),
  emoji             TEXT        NOT NULL CHECK (char_length(emoji) BETWEEN 1 AND 16),
  suggested_message TEXT        NOT NULL CHECK (char_length(suggested_message) BETWEEN 1 AND 500),
  sort_order        INTEGER     NOT NULL DEFAULT 1000,
  is_archived       BOOLEAN     NOT NULL DEFAULT FALSE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gift_message_templates_public
  ON gift_message_templates (occasion_type, sort_order, id)
  WHERE NOT is_archived;

INSERT INTO gift_message_templates
  (id, occasion_type, occasion, emoji, suggested_message, sort_order)
VALUES
  ('birthday-01', 'birthday', 'Birthday', '🎂', 'Wishing you a wonderful birthday! I hope this year brings you joy, laughter, and everything you deserve. 🎉', 10),
  ('birthday-02', 'birthday', 'Birthday', '🎈', 'Happy Birthday! A little surprise to make your special day even brighter. Enjoy every moment! 🎁', 20),
  ('birthday-03', 'birthday', 'Birthday', '🥳', 'Another year of being amazing! Celebrate yourself today — you have so much to be proud of.', 30),
  ('birthday-04', 'birthday', 'Birthday', '✨', 'May your birthday wishes come true and the year ahead be full of beautiful surprises. With love!', 40),
  ('wedding-01', 'wedding', 'Wedding', '💍', 'Congratulations on your wedding! May your life together be filled with patience, laughter, and lasting love.', 10),
  ('wedding-02', 'wedding', 'Wedding', '🥂', 'Wishing you both a joyful beginning and a lifetime of wonderful memories. Congratulations!', 20),
  ('wedding-03', 'wedding', 'Wedding', '💐', 'To a beautiful couple: may your partnership grow stronger and happier with every passing year.', 30),
  ('eid-01', 'eid', 'Eid', '🌙', 'Eid Mubarak! May this blessed celebration bring peace, joy, and abundant blessings to you and your family.', 10),
  ('eid-02', 'eid', 'Eid', '🤲', 'Wishing you a joyful Eid filled with gratitude, togetherness, and moments worth treasuring. Eid Mubarak!', 20),
  ('christmas-01', 'christmas', 'Christmas', '🎄', 'Merry Christmas! May your home be warm, your heart be light, and your holidays full of joy.', 10),
  ('christmas-02', 'christmas', 'Christmas', '❄️', 'Sending you a little festive cheer. Wishing you a peaceful Christmas and a bright New Year!', 20),
  ('anniversary-01', 'anniversary', 'Anniversary', '💞', 'Happy Anniversary! Here is to all the little moments that make your love story so special.', 10),
  ('anniversary-02', 'anniversary', 'Anniversary', '🥂', 'Celebrating another year of love, friendship, and choosing each other. Happy Anniversary!', 20),
  ('graduation-01', 'graduation', 'Graduation', '🎓', 'Congratulations, graduate! Your hard work brought you here, and your bright future is just beginning.', 10),
  ('graduation-02', 'graduation', 'Graduation', '🌟', 'You did it! Celebrate this incredible achievement — the world is ready for what you do next.', 20),
  ('valentines-01', 'valentines', 'Valentine’s Day', '❤️', 'Happy Valentine’s Day! I’m grateful for you today and every day. Sending you a little love.', 10),
  ('new-baby-01', 'new_baby', 'New Baby', '🍼', 'Welcome, little one! Wishing your growing family a lifetime of cuddles, laughter, and love.', 10),
  ('housewarming-01', 'housewarming', 'Housewarming', '🏡', 'Congratulations on your new home! May it be filled with good friends, happy memories, and plenty of laughter.', 10),
  ('thank-you-01', 'thank_you', 'Thank You', '🙏', 'Thank you for being there when it mattered. I appreciate your kindness more than words can say.', 10),
  ('thank-you-02', 'thank_you', 'Thank You', '💛', 'A little something to say a big thank you. Your generosity and thoughtfulness mean so much to me.', 20)
ON CONFLICT (id) DO NOTHING;
