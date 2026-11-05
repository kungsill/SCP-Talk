"""A harmless animated window used to test real window capture and publication."""
import time
import tkinter as tk

window = tk.Tk()
window.title('SCP Share Test Card')
window.geometry('620x350+700+100')
window.configure(bg='#132b45')
title = tk.Label(window, text='SCP TALK / SCREEN SHARE TEST', fg='white', bg='#132b45', font=('Segoe UI', 21, 'bold'))
title.pack(pady=25)
counter = tk.Label(window, fg='#57e2be', bg='#132b45', font=('Consolas', 38, 'bold'))
counter.pack(pady=15)
tk.Label(window, text='Synthetic test content only — no personal data', fg='white', bg='#132b45', font=('Segoe UI', 14)).pack(pady=20)
start = time.monotonic()
def tick():
    counter.configure(text=f'{time.monotonic()-start:07.1f} sec')
    window.after(100, tick)
tick()
window.mainloop()
